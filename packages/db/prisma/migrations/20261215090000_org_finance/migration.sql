-- ---------------------------------------------------------------------------
-- Organization finance: every event's money in one place, withdrawn at once
--
-- An organization's owner and admins see each of its events' sales, what
-- the organization is owed, what is paid out and when the rest opens
-- (app.org_finance), and withdraw everything ready with one press
-- (app.request_org_withdrawal). Underneath, that is one withdrawal per
-- event, each by the same rules as the event's own, grouped in a batch so
-- MakeMyEvent sends and marks them together.
-- ---------------------------------------------------------------------------

CREATE TABLE "withdrawal_batches" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" uuid NOT NULL,
  "requested_by" uuid,
  -- The same key twice is the same press.
  "idempotency_key" text NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT "withdrawal_batches_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "withdrawal_batches_organization_fkey" FOREIGN KEY ("organization_id")
    REFERENCES "organizations" ("id") ON DELETE RESTRICT,
  CONSTRAINT "withdrawal_batches_requested_by_fkey" FOREIGN KEY ("requested_by")
    REFERENCES "users" ("id") ON DELETE SET NULL,
  CONSTRAINT "withdrawal_batches_key" CHECK (idempotency_key ~ '^[A-Za-z0-9_-]{16,64}$')
);
CREATE UNIQUE INDEX "withdrawal_batches_idempotency_key_key"
  ON "withdrawal_batches" ("idempotency_key");
CREATE INDEX "withdrawal_batches_organization_id_created_at_idx"
  ON "withdrawal_batches" ("organization_id", "created_at" DESC);

ALTER TABLE "withdrawal_batches" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "withdrawal_batches" FROM PUBLIC;
-- Read by the organization's owner and admins, and by platform admins;
-- written only through the functions below.
GRANT SELECT ON "withdrawal_batches" TO app_user;
CREATE POLICY "withdrawal_batches_select" ON "withdrawal_batches" FOR SELECT TO app_user
  USING (app.manages_payouts(organization_id, NULL) OR app.is_platform_admin());

ALTER TABLE "withdrawals"
  ADD COLUMN "batch_id" uuid,
  ADD CONSTRAINT "withdrawals_batch_fkey" FOREIGN KEY ("batch_id")
    REFERENCES "withdrawal_batches" ("id") ON DELETE RESTRICT;
CREATE INDEX "withdrawals_batch_id_idx" ON "withdrawals" ("batch_id");
GRANT SELECT (batch_id) ON "withdrawals" TO app_user;

-- ---------------------------------------------------------------------------
-- One event's withdrawal, in a batch or alone
--
-- The body of app.request_withdrawal (20261214090000_withdrawals), moved
-- here unchanged but for the batch, so both ways of asking follow the same
-- rules. Not granted to app_user: reached only through the two functions
-- that call it.
-- ---------------------------------------------------------------------------

CREATE FUNCTION app.withdraw_event(
  target uuid, key text, use_saved boolean, p_method text, p_holder text,
  p_ifsc text, p_hint text, p_secret text, p_fingerprint text,
  p_pan_hint text, p_pan_secret text, batch uuid)
  RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  e public.events;
  d public.payout_details;
  b public.billing_details;
  existing uuid;
  amount bigint;
  is_new boolean;
  new_id uuid;
BEGIN
  IF NOT app.finance_access(target) THEN
    RAISE EXCEPTION 'withdraw: not allowed' USING ERRCODE = '42501';
  END IF;
  SELECT id INTO existing FROM public.withdrawals
   WHERE idempotency_key = key AND event_id = target;
  IF existing IS NOT NULL THEN RETURN existing; END IF;

  -- One request at a time per event, whoever presses.
  SELECT * INTO e FROM public.events WHERE id = target FOR UPDATE;
  IF e.status = 'cancelled' THEN
    RAISE EXCEPTION 'withdraw: cancelled';
  END IF;
  IF coalesce(app.withdrawal_opens_at(target) > now(), true) THEN
    RAISE EXCEPTION 'withdraw: not yet';
  END IF;
  IF EXISTS (SELECT 1 FROM public.withdrawals
             WHERE event_id = target AND status = 'requested') THEN
    RAISE EXCEPTION 'withdraw: open';
  END IF;
  amount := app.withdrawable(target);
  IF amount <= 0 THEN
    RAISE EXCEPTION 'withdraw: nothing';
  END IF;

  SELECT * INTO d FROM app.event_payout_details(target);
  IF use_saved THEN
    IF d.id IS NULL THEN
      RAISE EXCEPTION 'withdraw: no details';
    END IF;
    p_method := d.method; p_holder := d.holder_name; p_ifsc := d.ifsc;
    p_hint := d.destination_hint; p_secret := d.destination_secret;
    p_fingerprint := d.destination_fingerprint;
  END IF;
  -- The PAN is the billing details', whatever the destination.
  SELECT * INTO b FROM app.event_billing_details(target);
  IF b.id IS NULL THEN
    RAISE EXCEPTION 'withdraw: no billing';
  END IF;
  p_pan_hint := b.pan_hint; p_pan_secret := b.pan_secret;

  -- Anywhere but the saved destination is new, nothing saved included.
  is_new := d.id IS NULL OR d.destination_fingerprint IS DISTINCT FROM p_fingerprint;

  INSERT INTO public.withdrawals (event_id, requested_by, idempotency_key,
    amount_minor, currency, method, holder_name, ifsc, destination_hint,
    destination_secret, destination_fingerprint, pan_hint, pan_secret,
    new_destination, held_until, batch_id)
  VALUES (target, app.current_user_id(), key, amount, 'INR', p_method, p_holder,
    p_ifsc, p_hint, p_secret, p_fingerprint, p_pan_hint, p_pan_secret, is_new,
    CASE WHEN is_new THEN now() + interval '72 hours' END, batch)
  RETURNING id INTO new_id;

  INSERT INTO public.audit_log (event_id, action, target_id, details)
    VALUES (target, 'withdrawal.request', new_id::text,
            jsonb_build_object('amount_minor', amount, 'method', p_method,
              'destination', p_hint, 'new_destination', is_new,
              'batch_id', batch));
  RETURN new_id;
END
$$;
REVOKE ALL ON FUNCTION app.withdraw_event(uuid, text, boolean, text, text,
  text, text, text, text, text, text, uuid) FROM PUBLIC;

-- The event's own Finance page asks through here, as before.
CREATE OR REPLACE FUNCTION app.request_withdrawal(
  target uuid, key text, use_saved boolean, p_method text, p_holder text,
  p_ifsc text, p_hint text, p_secret text, p_fingerprint text,
  p_pan_hint text, p_pan_secret text)
  RETURNS uuid
  LANGUAGE sql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT app.withdraw_event(target, key, use_saved, p_method, p_holder,
      p_ifsc, p_hint, p_secret, p_fingerprint, p_pan_hint, p_pan_secret, NULL)
  $$;

-- ---------------------------------------------------------------------------
-- What the organization's Finance page shows
-- ---------------------------------------------------------------------------

-- Each of the organization's events that has taken money or paid any out:
-- its sales (ticket prices times places, on paid orders), what the
-- organization earned of them (share), what was paid out, the open
-- request's amount, and when withdrawing opens. One grouped read of the
-- orders on (event_id, status) and of the withdrawals on (event_id, ...),
-- never a call per event. Its owner and admins only, both steps.
CREATE FUNCTION app.org_finance(org uuid)
  RETURNS TABLE (event_id uuid, title text, slug text, status text,
    starts_at timestamptz, ends_at timestamptz, sales bigint, share bigint,
    paid_out bigint, requested bigint, opens_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
#variable_conflict use_column
DECLARE
  wait interval;
BEGIN
  IF org IS NULL OR NOT app.manages_payouts(org, NULL) THEN
    RAISE EXCEPTION 'withdraw: not allowed' USING ERRCODE = '42501';
  END IF;
  -- The organization's first payout waits longer (app.withdrawal_opens_at).
  wait := CASE WHEN EXISTS (
      SELECT 1 FROM public.withdrawals w
      JOIN public.events x ON x.id = w.event_id
      WHERE x.organization_id = org AND w.status = 'paid')
    THEN interval '24 hours' ELSE interval '72 hours' END;
  RETURN QUERY
    WITH ev AS (
      SELECT e.id, e.title, e.slug, e.status, e.starts_at, e.ends_at
      FROM public.events e WHERE e.organization_id = org
    ), sold AS (
      SELECT o.event_id,
             sum(o.price_minor * o.quantity)::bigint AS sales,
             sum(o.organizer_share_minor)::bigint AS share
      FROM public.orders o
      WHERE o.event_id IN (SELECT id FROM ev) AND o.status = 'paid'
      GROUP BY o.event_id
    ), withdrawn AS (
      SELECT w.event_id,
             coalesce(sum(w.amount_minor) FILTER (WHERE w.status = 'paid'), 0)::bigint AS paid,
             coalesce(sum(w.amount_minor) FILTER (WHERE w.status = 'requested'), 0)::bigint AS open
      FROM public.withdrawals w
      WHERE w.event_id IN (SELECT id FROM ev)
      GROUP BY w.event_id
    )
    SELECT ev.id, ev.title, ev.slug, ev.status, ev.starts_at, ev.ends_at,
           coalesce(sold.sales, 0), coalesce(sold.share, 0),
           coalesce(withdrawn.paid, 0), coalesce(withdrawn.open, 0),
           coalesce(ev.ends_at, ev.starts_at) + wait
    FROM ev
    LEFT JOIN sold ON sold.event_id = ev.id
    LEFT JOIN withdrawn ON withdrawn.event_id = ev.id
    WHERE sold.event_id IS NOT NULL OR withdrawn.event_id IS NOT NULL;
END
$$;
REVOKE ALL ON FUNCTION app.org_finance(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.org_finance(uuid) TO app_user;

-- ---------------------------------------------------------------------------
-- Withdrawing everything ready, with one press
-- ---------------------------------------------------------------------------

-- Every event of the organization whose withdrawal is open, with a balance
-- and no request waiting, withdrawn to its payout details in one batch.
-- The events are locked in id order, so two presses never deadlock; the
-- second finds the first's requests and has nothing left. Any refusal
-- (missing details, say) refuses the whole press. Returns the batch.
CREATE FUNCTION app.request_org_withdrawal(org uuid, key text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  batch uuid;
  ev record;
  made int := 0;
BEGIN
  IF org IS NULL OR NOT app.manages_payouts(org, NULL) THEN
    RAISE EXCEPTION 'withdraw: not allowed' USING ERRCODE = '42501';
  END IF;
  SELECT id INTO batch FROM public.withdrawal_batches
   WHERE idempotency_key = key AND organization_id = org;
  IF batch IS NOT NULL THEN RETURN batch; END IF;

  INSERT INTO public.withdrawal_batches (organization_id, requested_by, idempotency_key)
  VALUES (org, app.current_user_id(), key)
  ON CONFLICT (idempotency_key) DO NOTHING
  RETURNING id INTO batch;
  IF batch IS NULL THEN
    -- The same key, pressed at the same moment: that press's batch.
    SELECT id INTO batch FROM public.withdrawal_batches
     WHERE idempotency_key = key AND organization_id = org;
    IF batch IS NULL THEN
      RAISE EXCEPTION 'withdraw: not allowed' USING ERRCODE = '42501';
    END IF;
    RETURN batch;
  END IF;

  PERFORM 1 FROM public.events e
   WHERE e.organization_id = org AND e.status <> 'cancelled'
     AND coalesce(app.withdrawal_opens_at(e.id) <= now(), false)
   ORDER BY e.id
   FOR UPDATE;

  FOR ev IN
    SELECT e.id FROM public.events e
     WHERE e.organization_id = org AND e.status <> 'cancelled'
       AND coalesce(app.withdrawal_opens_at(e.id) <= now(), false)
       AND NOT EXISTS (SELECT 1 FROM public.withdrawals w
                       WHERE w.event_id = e.id AND w.status = 'requested')
       AND app.withdrawable(e.id) > 0
     ORDER BY e.id
  LOOP
    -- Each event's own key, from the press's: 43 base64url characters.
    PERFORM app.withdraw_event(ev.id,
      left(translate(encode(sha256(convert_to(key || ':' || ev.id::text, 'UTF8')),
        'base64'), '+/=', '-_'), 43),
      true, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, batch);
    made := made + 1;
  END LOOP;

  IF made = 0 THEN
    IF EXISTS (SELECT 1 FROM public.withdrawals w
               JOIN public.events e ON e.id = w.event_id
               WHERE e.organization_id = org AND w.status = 'requested') THEN
      RAISE EXCEPTION 'withdraw: open';
    END IF;
    RAISE EXCEPTION 'withdraw: nothing';
  END IF;
  RETURN batch;
END
$$;
REVOKE ALL ON FUNCTION app.request_org_withdrawal(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.request_org_withdrawal(uuid, text) TO app_user;

-- Cancels the batch's requests not yet decided. A request already cancelled
-- from its event's page is left as it is.
CREATE FUNCTION app.cancel_withdrawal_batch(target uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  org uuid;
  w record;
  done int := 0;
BEGIN
  SELECT organization_id INTO org FROM public.withdrawal_batches WHERE id = target;
  IF org IS NULL OR NOT app.manages_payouts(org, NULL) THEN
    RAISE EXCEPTION 'withdraw: not allowed' USING ERRCODE = '42501';
  END IF;
  FOR w IN SELECT id FROM public.withdrawals
            WHERE batch_id = target AND status = 'requested'
            ORDER BY id FOR UPDATE
  LOOP
    PERFORM app.cancel_withdrawal(w.id);
    done := done + 1;
  END LOOP;
  IF done = 0 THEN
    RAISE EXCEPTION 'withdraw: decided';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION app.cancel_withdrawal_batch(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.cancel_withdrawal_batch(uuid) TO app_user;

-- MakeMyEvent sent the batch in one transfer: every request still waiting
-- in it is marked paid with that reference, or none is (one held, say).
CREATE FUNCTION app.pay_withdrawal_batch(target uuid, p_utr text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  w record;
  done int := 0;
BEGIN
  IF NOT app.is_platform_admin() THEN
    RAISE EXCEPTION 'withdraw: not allowed' USING ERRCODE = '42501';
  END IF;
  FOR w IN SELECT id FROM public.withdrawals
            WHERE batch_id = target AND status = 'requested'
            ORDER BY id FOR UPDATE
  LOOP
    PERFORM app.pay_withdrawal(w.id, p_utr);
    done := done + 1;
  END LOOP;
  IF done = 0 THEN
    RAISE EXCEPTION 'withdraw: decided';
  END IF;
END
$$;

-- MakeMyEvent will not pay the batch, and says why: every request waiting
-- in it, or none.
CREATE FUNCTION app.reject_withdrawal_batch(target uuid, p_reason text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  w record;
  done int := 0;
BEGIN
  IF NOT app.is_platform_admin() THEN
    RAISE EXCEPTION 'withdraw: not allowed' USING ERRCODE = '42501';
  END IF;
  FOR w IN SELECT id FROM public.withdrawals
            WHERE batch_id = target AND status = 'requested'
            ORDER BY id FOR UPDATE
  LOOP
    PERFORM app.reject_withdrawal(w.id, p_reason);
    done := done + 1;
  END LOOP;
  IF done = 0 THEN
    RAISE EXCEPTION 'withdraw: decided';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION app.pay_withdrawal_batch(uuid, text),
  app.reject_withdrawal_batch(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.pay_withdrawal_batch(uuid, text),
  app.reject_withdrawal_batch(uuid, text) TO app_user;

-- Who hears about a batch: everyone who hears about any request in it.
CREATE FUNCTION app.batch_recipients(target uuid) RETURNS text[]
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT array_agg(DISTINCT r.email)
    FROM public.withdrawals w
    CROSS JOIN LATERAL unnest(app.withdrawal_recipients(w.id)) AS r(email)
    WHERE w.batch_id = target
  $$;
REVOKE ALL ON FUNCTION app.batch_recipients(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.batch_recipients(uuid) TO app_user;

-- The admin page's list, now with each request's batch.
DROP FUNCTION app.admin_withdrawals();
CREATE FUNCTION app.admin_withdrawals()
  RETURNS TABLE (id uuid, event_id uuid, event_title text, event_slug text,
    organization_name text, requested_by_email text, amount_minor bigint,
    method text, holder_name text, ifsc text, destination_hint text,
    pan_hint text, new_destination boolean, held_until timestamptz,
    status text, utr text, reason text, created_at timestamptz,
    decided_at timestamptz, batch_id uuid)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF NOT app.is_platform_admin() THEN
    RAISE EXCEPTION 'withdraw: not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT * FROM (
      (SELECT w.id, w.event_id, e.title, e.slug, o.name, u.email,
         w.amount_minor, w.method, w.holder_name, w.ifsc, w.destination_hint,
         w.pan_hint, w.new_destination, w.held_until, w.status, w.utr,
         w.reason, w.created_at, w.decided_at, w.batch_id
       FROM public.withdrawals w
       JOIN public.events e ON e.id = w.event_id
       LEFT JOIN public.organizations o ON o.id = e.organization_id
       LEFT JOIN public.users u ON u.id = w.requested_by
       WHERE w.status = 'requested'
       ORDER BY w.created_at)
      UNION ALL
      (SELECT w.id, w.event_id, e.title, e.slug, o.name, u.email,
         w.amount_minor, w.method, w.holder_name, w.ifsc, w.destination_hint,
         w.pan_hint, w.new_destination, w.held_until, w.status, w.utr,
         w.reason, w.created_at, w.decided_at, w.batch_id
       FROM public.withdrawals w
       JOIN public.events e ON e.id = w.event_id
       LEFT JOIN public.organizations o ON o.id = e.organization_id
       LEFT JOIN public.users u ON u.id = w.requested_by
       WHERE w.status <> 'requested'
       ORDER BY w.decided_at DESC
       LIMIT 50)
    ) AS listed;
END
$$;
REVOKE ALL ON FUNCTION app.admin_withdrawals() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.admin_withdrawals() TO app_user;

-- Supabase's API roles get nothing, as with every other table.
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.withdrawal_batches FROM %I', r);
    END IF;
  END LOOP;
END
$$;
