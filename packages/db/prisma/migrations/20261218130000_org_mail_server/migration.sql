-- ---------------------------------------------------------------------------
-- Custom mail: an organization's own mail server (SMTP)
--
-- When an organization saves one, the emails its events send to guests
-- (passes, cancellations, waiting-list offers, ticket invites) go out
-- through that server, from the organization's own address. Turning it off
-- deletes the row: the saved login goes with it. Sign-in, two-step, team
-- and payout emails always come from MakeMyEvent.
--
-- The password, and the whole login with it, is encrypted by the app before
-- it reaches the database (lib/payout-crypto.ts, kind "smtp"): `sealed`
-- holds ciphertext the database cannot read. host, port, username and
-- from_address are kept in the clear as well, for the settings screen; the
-- password is never shown again.
-- ---------------------------------------------------------------------------

CREATE TABLE "org_mail_servers" (
  "organization_id" uuid NOT NULL,
  "host" text NOT NULL,
  "port" integer NOT NULL,
  "username" text NOT NULL,
  "from_address" text NOT NULL,
  "sealed" text NOT NULL,
  "updated_by" uuid,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT "org_mail_servers_pkey" PRIMARY KEY ("organization_id"),
  CONSTRAINT "org_mail_servers_organization_fkey" FOREIGN KEY ("organization_id")
    REFERENCES "organizations" ("id") ON DELETE CASCADE,
  CONSTRAINT "org_mail_servers_updated_by_fkey" FOREIGN KEY ("updated_by")
    REFERENCES "users" ("id") ON DELETE SET NULL,
  -- 465 is TLS from the start; 587 and 2525 must upgrade with STARTTLS.
  -- Port 25 is left out: hosting providers block it.
  CONSTRAINT "org_mail_servers_port" CHECK (port IN (465, 587, 2525)),
  CONSTRAINT "org_mail_servers_host" CHECK (
    length(host) BETWEEN 3 AND 253
    AND host ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'
    -- A name, never an address typed in.
    AND host !~ '^[0-9.]+$'),
  CONSTRAINT "org_mail_servers_lengths" CHECK (
    length(username) BETWEEN 1 AND 254
    AND length(from_address) BETWEEN 3 AND 254
    AND from_address ~ '^[^\s@<>"]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$'
    AND sealed LIKE 'p1.%' AND length(sealed) BETWEEN 1 AND 4000)
);

ALTER TABLE "org_mail_servers" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "org_mail_servers" FROM PUBLIC;

-- The organization's owner and admins, signed in with both steps: the same
-- people who manage where its money goes.
GRANT SELECT ON "org_mail_servers" TO app_user;
GRANT INSERT (organization_id, host, port, username, from_address, sealed,
  created_at, updated_at)
  ON "org_mail_servers" TO app_user;
GRANT UPDATE (host, port, username, from_address, sealed)
  ON "org_mail_servers" TO app_user;
GRANT DELETE ON "org_mail_servers" TO app_user;

CREATE POLICY "org_mail_servers_select" ON "org_mail_servers" FOR SELECT TO app_user
  USING (app.manages_payouts(organization_id, NULL));
CREATE POLICY "org_mail_servers_insert" ON "org_mail_servers" FOR INSERT TO app_user
  WITH CHECK (app.manages_payouts(organization_id, NULL));
CREATE POLICY "org_mail_servers_update" ON "org_mail_servers" FOR UPDATE TO app_user
  USING (app.manages_payouts(organization_id, NULL))
  WITH CHECK (app.manages_payouts(organization_id, NULL));
CREATE POLICY "org_mail_servers_delete" ON "org_mail_servers" FOR DELETE TO app_user
  USING (app.manages_payouts(organization_id, NULL));

-- Who changed it and when are the database's to say; every change is in the
-- audit log, with the server and the address, never the login.
CREATE FUNCTION app.stamp_org_mail_server() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Not logged when the organization itself is going.
    IF EXISTS (SELECT 1 FROM public.organizations WHERE id = OLD.organization_id) THEN
      INSERT INTO public.audit_log (organization_id, actor_id, action, target_id, details)
        VALUES (OLD.organization_id, app.current_user_id(), 'mail_server.remove',
                OLD.organization_id::text,
                jsonb_build_object('host', OLD.host, 'from', OLD.from_address));
    END IF;
    RETURN OLD;
  END IF;
  NEW.updated_by := app.current_user_id();
  NEW.updated_at := now();
  IF TG_OP = 'INSERT' THEN NEW.created_at := now(); END IF;
  INSERT INTO public.audit_log (organization_id, actor_id, action, target_id, details)
    VALUES (NEW.organization_id, app.current_user_id(),
            CASE TG_OP WHEN 'INSERT' THEN 'mail_server.add' ELSE 'mail_server.change' END,
            NEW.organization_id::text,
            jsonb_build_object('host', NEW.host, 'port', NEW.port,
              'from', NEW.from_address));
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.stamp_org_mail_server() FROM PUBLIC;
CREATE TRIGGER org_mail_servers_stamp
  BEFORE INSERT OR UPDATE OR DELETE ON "org_mail_servers"
  FOR EACH ROW EXECUTE FUNCTION app.stamp_org_mail_server();

-- The mail server an event's guest emails go through, for whoever sends
-- them: a guest cancelling from their ticket, a visitor registering, the
-- waiting list (app_payments, which reads no table). It gives only what an
-- email needs: the sealed login, which only the app's key opens, the From
-- address, which every email shows anyway, and the organization's name for
-- the From line. No row for an event without an organization or without a
-- server.
CREATE FUNCTION app.event_mail_server(p_event uuid)
  RETURNS TABLE (organization_id uuid, org_name text, from_address text, sealed text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT o.id, o.name, m.from_address, m.sealed
      FROM public.events e
      JOIN public.organizations o ON o.id = e.organization_id
      JOIN public.org_mail_servers m ON m.organization_id = o.id
     WHERE e.id = p_event
  $$;
REVOKE ALL ON FUNCTION app.event_mail_server(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.event_mail_server(uuid) TO app_user, app_payments;
