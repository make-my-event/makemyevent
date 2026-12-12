-- ---------------------------------------------------------------------------
-- Keeping data only as long as it is needed
--
-- Run nightly by the retention job (apps/web/src/app/api/retention/run),
-- which QStash calls, as the app_retention role. Following India's DPDP
-- Rules, 2025:
--
--   accounts      not signed in to for three years are erased, as deleting
--                 one's own account erases it (app.erase_account), after a
--                 warning email at least 48 hours before. Signing in again
--                 clears the warning. An account that still owns something
--                 (app.account_blockers_of) is left and reported.
--   guest data    of events that ended three years ago is erased, as
--                 removing an event erases it: guests without a payment,
--                 every answer and check-in, the team, invitations, the
--                 blocklist. Paid guests' rows stay for their orders.
--   paid orders   are kept eight years from payment (Income Tax Act books,
--                 GST records), then the purchaser's and the guest's name,
--                 email and phone are replaced; the amounts stay for the
--                 ledger.
--
-- Each pass handles a bounded batch, so a backlog runs down over nights
-- rather than in one long transaction. Every pass is in the audit log.
-- ---------------------------------------------------------------------------

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_retention') THEN
    CREATE ROLE app_retention NOLOGIN;
  END IF;
END
$$;

GRANT app_retention TO CURRENT_USER;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_login') THEN
    GRANT app_retention TO app_login WITH INHERIT FALSE, SET TRUE, ADMIN FALSE;
  END IF;
END
$$;
GRANT USAGE ON SCHEMA app TO app_retention;

-- When the warning email went, while no sign-in has followed it.
ALTER TABLE "users" ADD COLUMN "inactivity_warned_at" timestamptz;
-- When an event's guest data was erased for age.
ALTER TABLE "events" ADD COLUMN "guests_erased_at" timestamptz;
-- When an order's names and contacts were replaced for age.
ALTER TABLE "orders" ADD COLUMN "contacts_erased_at" timestamptz;
-- No index for the job's scans: once a night, off the request path.

-- ---------------------------------------------------------------------------
-- Accounts
-- ---------------------------------------------------------------------------

-- Notes the warning for an account the job found unused, once; true when
-- this call noted it, so the email goes once. Someone who signed in but
-- never opened the dashboard has no row yet: it is made from the address
-- they signed in with, so their warning is kept like anyone's.
CREATE FUNCTION app.retention_warn(target uuid, address text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  noted integer;
BEGIN
  INSERT INTO public.users (id, email, display_name)
  VALUES (target, lower(address), left(split_part(lower(address), '@', 1), 100))
  ON CONFLICT DO NOTHING;
  UPDATE public.users SET inactivity_warned_at = now()
   WHERE id = target AND inactivity_warned_at IS NULL
     AND email NOT LIKE '%@deleted.invalid';
  GET DIAGNOSTICS noted = ROW_COUNT;
  IF noted > 0 THEN
    INSERT INTO public.audit_log (action, target_id)
    VALUES ('retention.warn', target::text);
  END IF;
  RETURN noted > 0;
END
$$;

-- Who has been warned and not yet erased, for the job to clear those who
-- have signed in since.
CREATE FUNCTION app.retention_warned() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT id FROM public.users
     WHERE inactivity_warned_at IS NOT NULL
       AND email NOT LIKE '%@deleted.invalid'
  $$;

-- They signed in again: the warning no longer stands.
CREATE FUNCTION app.retention_clear(target uuid) RETURNS void
  LANGUAGE sql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    UPDATE public.users SET inactivity_warned_at = NULL
     WHERE id = target AND inactivity_warned_at IS NOT NULL
  $$;

-- Erases an account warned at least 48 hours ago; 'erased', 'not_warned',
-- 'gone', or what still stands in the way ('blocked: ...').
CREATE FUNCTION app.retention_erase(target uuid) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  who public.users;
  blockers text[];
BEGIN
  SELECT * INTO who FROM public.users u WHERE u.id = target FOR UPDATE;
  IF NOT FOUND OR who.email LIKE '%@deleted.invalid' THEN
    RETURN 'gone';
  END IF;
  IF who.inactivity_warned_at IS NULL
     OR who.inactivity_warned_at > now() - interval '48 hours' THEN
    RETURN 'not_warned';
  END IF;
  blockers := app.account_blockers_of(target);
  IF cardinality(blockers) > 0 THEN
    RETURN 'blocked: ' || array_to_string(blockers, ',');
  END IF;
  PERFORM app.erase_account(target, 'retention.erase_account');
  RETURN 'erased';
END
$$;

-- ---------------------------------------------------------------------------
-- Events and orders
-- ---------------------------------------------------------------------------

-- Erases the guest data of up to `batch` events that ended three years ago.
CREATE FUNCTION app.retention_erase_events(batch integer) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  ev record;
  done integer := 0;
  erased integer;
BEGIN
  FOR ev IN
    SELECT e.id FROM public.events e
     WHERE e.guests_erased_at IS NULL
       AND coalesce(e.ends_at, e.starts_at) < now() - interval '3 years'
     ORDER BY coalesce(e.ends_at, e.starts_at)
     LIMIT least(greatest(batch, 1), 500)
     FOR UPDATE SKIP LOCKED
  LOOP
    DELETE FROM public.registrations r
     WHERE r.event_id = ev.id
       AND NOT EXISTS (SELECT 1 FROM public.orders o WHERE o.registration_id = r.id);
    GET DIAGNOSTICS erased = ROW_COUNT;
    DELETE FROM public.registration_answers a WHERE a.event_id = ev.id;
    DELETE FROM public.check_ins c WHERE c.event_id = ev.id;
    DELETE FROM public.event_members m WHERE m.event_id = ev.id;
    DELETE FROM public.ticket_invites i WHERE i.event_id = ev.id;
    DELETE FROM public.blocked_contacts b WHERE b.event_id = ev.id;
    UPDATE public.events SET guests_erased_at = now() WHERE id = ev.id;
    INSERT INTO public.audit_log (event_id, action, target_id, details)
    VALUES (ev.id, 'retention.erase_guests', ev.id::text,
      jsonb_build_object('guests_erased', erased));
    done := done + 1;
  END LOOP;
  RETURN done;
END
$$;

-- Replaces names and contacts on up to `batch` orders paid eight years ago,
-- and on their guests' rows.
CREATE FUNCTION app.retention_erase_orders(batch integer) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  done integer;
BEGIN
  WITH due AS (
    SELECT o.id FROM public.orders o
     WHERE o.contacts_erased_at IS NULL
       AND o.paid_at < now() - interval '8 years'
     ORDER BY o.paid_at
     LIMIT least(greatest(batch, 1), 2000)
     FOR UPDATE SKIP LOCKED
  ), guests AS (
    UPDATE public.registrations r
       SET attendee_name = 'Erased',
           attendee_email = 'erased-' || r.id::text || '@deleted.invalid'
      FROM public.orders o
     WHERE o.id IN (SELECT id FROM due) AND r.id = o.registration_id
  )
  UPDATE public.orders o
     SET purchaser_name = 'Erased',
         purchaser_email = 'erased-' || o.id::text || '@deleted.invalid',
         purchaser_phone = '+00000000',
         contacts_erased_at = now()
   WHERE o.id IN (SELECT id FROM due);
  GET DIAGNOSTICS done = ROW_COUNT;
  IF done > 0 THEN
    INSERT INTO public.audit_log (action, details)
    VALUES ('retention.erase_orders', jsonb_build_object('orders', done));
  END IF;
  RETURN done;
END
$$;

REVOKE ALL ON FUNCTION app.retention_warn(uuid, text), app.retention_warned(),
  app.retention_clear(uuid),
  app.retention_erase(uuid), app.retention_erase_events(integer),
  app.retention_erase_orders(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.retention_warn(uuid, text), app.retention_warned(),
  app.retention_clear(uuid),
  app.retention_erase(uuid), app.retention_erase_events(integer),
  app.retention_erase_orders(integer) TO app_retention;
