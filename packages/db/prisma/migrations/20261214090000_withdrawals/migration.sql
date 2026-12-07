-- ---------------------------------------------------------------------------
-- Withdrawals: an organizer's earnings, paid out on request
--
-- All ticket money settles to MakeMyEvent. Once an event is over, someone
-- with finance access (app.finance_access) asks to withdraw the whole
-- balance to a bank account or UPI ID; MakeMyEvent sends it by hand and
-- marks it paid with the bank's reference (UTR).
--
--   payout_details   where a workspace's money goes by default: one row for
--                    an organization, or for a person's own events
--   withdrawals      each request, with where it was sent
--   platform_admins  who may mark a request paid or rejected (MakeMyEvent)
--
-- Account numbers, UPI IDs and PAN are encrypted by the app before they
-- reach the database (lib/payout-crypto.ts): the columns named *_secret hold
-- ciphertext the database cannot read. *_hint holds what screens show
-- (the last four characters); *_fingerprint a keyed hash of the
-- destination, to tell whether a request goes somewhere new.
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- Platform admins
-- ---------------------------------------------------------------------------

CREATE TABLE "platform_admins" (
  "user_id" uuid NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "platform_admins_pkey" PRIMARY KEY ("user_id"),
  CONSTRAINT "platform_admins_user_fkey" FOREIGN KEY ("user_id")
    REFERENCES "users" ("id") ON DELETE CASCADE
);
-- Added by hand, by whoever runs the database; no role may read or change it.
ALTER TABLE "platform_admins" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "platform_admins" FROM PUBLIC;

-- A platform admin, signed in with both steps.
CREATE FUNCTION app.is_platform_admin() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT app.has_two_step() AND EXISTS (
      SELECT 1 FROM public.platform_admins a
      WHERE a.user_id = app.current_user_id())
  $$;
REVOKE ALL ON FUNCTION app.is_platform_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.is_platform_admin() TO app_user;

-- ---------------------------------------------------------------------------
-- Payout details
-- ---------------------------------------------------------------------------

CREATE TABLE "payout_details" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  -- Exactly one: an organization's, a person's for the events they host
  -- themselves, or one event's own, which wins over either.
  "organization_id" uuid,
  "user_id" uuid,
  "event_id" uuid,
  -- bank or upi
  "method" text NOT NULL,
  "holder_name" text NOT NULL,
  -- A bank account's branch code; null for UPI.
  "ifsc" text,
  "destination_hint" text NOT NULL,
  "destination_secret" text NOT NULL,
  "destination_fingerprint" text NOT NULL,
  "updated_by" uuid,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT "payout_details_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payout_details_organization_fkey" FOREIGN KEY ("organization_id")
    REFERENCES "organizations" ("id") ON DELETE CASCADE,
  CONSTRAINT "payout_details_user_fkey" FOREIGN KEY ("user_id")
    REFERENCES "users" ("id") ON DELETE CASCADE,
  CONSTRAINT "payout_details_event_fkey" FOREIGN KEY ("event_id")
    REFERENCES "events" ("id") ON DELETE CASCADE,
  CONSTRAINT "payout_details_updated_by_fkey" FOREIGN KEY ("updated_by")
    REFERENCES "users" ("id") ON DELETE SET NULL,
  CONSTRAINT "payout_details_owner" CHECK (
    num_nonnulls(organization_id, user_id, event_id) = 1),
  CONSTRAINT "payout_details_method" CHECK (method IN ('bank', 'upi')),
  CONSTRAINT "payout_details_ifsc" CHECK (
    CASE method
      WHEN 'bank' THEN ifsc IS NOT NULL AND ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'
      ELSE ifsc IS NULL
    END),
  CONSTRAINT "payout_details_holder" CHECK (length(holder_name) BETWEEN 1 AND 120),
  CONSTRAINT "payout_details_lengths" CHECK (
    length(destination_hint) BETWEEN 1 AND 40
    AND length(destination_secret) BETWEEN 1 AND 1000
    AND destination_fingerprint ~ '^[A-Za-z0-9_-]{43}$')
);
CREATE UNIQUE INDEX "payout_details_organization_id_key"
  ON "payout_details" ("organization_id");
CREATE UNIQUE INDEX "payout_details_user_id_key" ON "payout_details" ("user_id");
CREATE UNIQUE INDEX "payout_details_event_id_key" ON "payout_details" ("event_id");

ALTER TABLE "payout_details" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "payout_details" FROM PUBLIC;

-- Who may see and change a workspace's payout details: an organization's
-- owner and admins; a person, their own. Both steps, always.
CREATE FUNCTION app.manages_payouts(org uuid, person uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT app.has_two_step() AND CASE
      WHEN org IS NOT NULL THEN coalesce(app.org_role(org) IN ('owner', 'admin'), false)
      ELSE person = app.current_user_id()
    END
  $$;
REVOKE ALL ON FUNCTION app.manages_payouts(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.manages_payouts(uuid, uuid) TO app_user;

-- An event's own: anyone with its finance access, with both steps.
CREATE FUNCTION app.edits_payouts(org uuid, person uuid, ev uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT CASE
      WHEN ev IS NOT NULL THEN app.has_two_step() AND app.finance_access(ev)
      ELSE app.manages_payouts(org, person)
    END
  $$;
REVOKE ALL ON FUNCTION app.edits_payouts(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.edits_payouts(uuid, uuid, uuid) TO app_user;

GRANT SELECT ON "payout_details" TO app_user;
GRANT INSERT (organization_id, user_id, event_id, method, holder_name, ifsc,
  destination_hint, destination_secret, destination_fingerprint, created_at,
  updated_at)
  ON "payout_details" TO app_user;
GRANT UPDATE (method, holder_name, ifsc, destination_hint, destination_secret,
  destination_fingerprint)
  ON "payout_details" TO app_user;
-- Only an event's own are removed: the event goes back to the default.
GRANT DELETE ON "payout_details" TO app_user;

CREATE POLICY "payout_details_select" ON "payout_details" FOR SELECT TO app_user
  USING (app.edits_payouts(organization_id, user_id, event_id));
CREATE POLICY "payout_details_insert" ON "payout_details" FOR INSERT TO app_user
  WITH CHECK (app.edits_payouts(organization_id, user_id, event_id));
CREATE POLICY "payout_details_update" ON "payout_details" FOR UPDATE TO app_user
  USING (app.edits_payouts(organization_id, user_id, event_id))
  WITH CHECK (app.edits_payouts(organization_id, user_id, event_id));
CREATE POLICY "payout_details_delete" ON "payout_details" FOR DELETE TO app_user
  USING (event_id IS NOT NULL AND app.edits_payouts(NULL, NULL, event_id));

-- Who changed it and when are the database's to say (the times Prisma
-- sends are overwritten); every change is in
-- the audit log, with what screens show and never the secrets.
CREATE FUNCTION app.stamp_payout_details() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Back to the default; not logged when the event itself is going.
    IF EXISTS (SELECT 1 FROM public.events WHERE id = OLD.event_id) THEN
      INSERT INTO public.audit_log (event_id, action, target_id, details)
        VALUES (OLD.event_id, 'payout_details.reset', OLD.id::text,
                jsonb_build_object('method', OLD.method,
                  'destination', OLD.destination_hint));
    END IF;
    RETURN OLD;
  END IF;
  NEW.updated_by := app.current_user_id();
  NEW.updated_at := now();
  IF TG_OP = 'INSERT' THEN NEW.created_at := now(); END IF;
  INSERT INTO public.audit_log (organization_id, event_id, action, target_id, details)
    VALUES (NEW.organization_id, NEW.event_id,
            CASE TG_OP WHEN 'INSERT' THEN 'payout_details.add'
              ELSE 'payout_details.change' END,
            NEW.id::text,
            jsonb_build_object('method', NEW.method,
              'destination', NEW.destination_hint,
              'user_id', NEW.user_id));
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.stamp_payout_details() FROM PUBLIC;
CREATE TRIGGER payout_details_stamp
  BEFORE INSERT OR UPDATE OR DELETE ON "payout_details"
  FOR EACH ROW EXECUTE FUNCTION app.stamp_payout_details();

-- ---------------------------------------------------------------------------
-- Billing details
--
-- Who MakeMyEvent's fee invoices are made out to, and the PAN a withdrawal
-- is recorded against. Like payout details: an organization's or a host's
-- own as the default, and one event's own, which wins over it. The PAN is
-- encrypted by the app; the database keeps a hint.
-- ---------------------------------------------------------------------------

CREATE TABLE "billing_details" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" uuid,
  "user_id" uuid,
  "event_id" uuid,
  "legal_name" text NOT NULL,
  "address_line1" text NOT NULL,
  "address_line2" text,
  "city" text NOT NULL,
  -- The state's two-digit GST code: it decides the tax an invoice carries.
  "state_code" text NOT NULL,
  "postcode" text NOT NULL,
  -- Optional; its first two digits are the state's code.
  "gstin" text,
  "pan_hint" text NOT NULL,
  "pan_secret" text NOT NULL,
  "billing_email" text NOT NULL,
  "updated_by" uuid,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT "billing_details_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "billing_details_organization_fkey" FOREIGN KEY ("organization_id")
    REFERENCES "organizations" ("id") ON DELETE CASCADE,
  CONSTRAINT "billing_details_user_fkey" FOREIGN KEY ("user_id")
    REFERENCES "users" ("id") ON DELETE CASCADE,
  CONSTRAINT "billing_details_event_fkey" FOREIGN KEY ("event_id")
    REFERENCES "events" ("id") ON DELETE CASCADE,
  CONSTRAINT "billing_details_updated_by_fkey" FOREIGN KEY ("updated_by")
    REFERENCES "users" ("id") ON DELETE SET NULL,
  CONSTRAINT "billing_details_owner" CHECK (
    num_nonnulls(organization_id, user_id, event_id) = 1),
  CONSTRAINT "billing_details_lengths" CHECK (
    length(legal_name) BETWEEN 1 AND 160
    AND length(address_line1) BETWEEN 1 AND 200
    AND (address_line2 IS NULL OR length(address_line2) BETWEEN 1 AND 200)
    AND length(city) BETWEEN 1 AND 100
    AND length(pan_hint) BETWEEN 1 AND 20
    AND length(pan_secret) BETWEEN 1 AND 1000),
  CONSTRAINT "billing_details_state" CHECK (state_code IN (
    '01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12',
    '13', '14', '15', '16', '17', '18', '19', '20', '21', '22', '23', '24',
    '26', '27', '29', '30', '31', '32', '33', '34', '35', '36', '37', '38')),
  CONSTRAINT "billing_details_postcode" CHECK (postcode ~ '^[1-9][0-9]{5}$'),
  CONSTRAINT "billing_details_gstin" CHECK (gstin IS NULL OR (
    gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'
    AND left(gstin, 2) = state_code)),
  CONSTRAINT "billing_details_email" CHECK (
    length(billing_email) <= 254 AND billing_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')
);
CREATE UNIQUE INDEX "billing_details_organization_id_key"
  ON "billing_details" ("organization_id");
CREATE UNIQUE INDEX "billing_details_user_id_key" ON "billing_details" ("user_id");
CREATE UNIQUE INDEX "billing_details_event_id_key" ON "billing_details" ("event_id");

ALTER TABLE "billing_details" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "billing_details" FROM PUBLIC;

-- The same people as payout details (app.edits_payouts).
GRANT INSERT (organization_id, user_id, event_id, legal_name, address_line1,
  address_line2, city, state_code, postcode, gstin, pan_hint, pan_secret,
  billing_email, created_at, updated_at)
  ON "billing_details" TO app_user;
GRANT UPDATE (legal_name, address_line1, address_line2, city, state_code,
  postcode, gstin, pan_hint, pan_secret, billing_email)
  ON "billing_details" TO app_user;
GRANT DELETE ON "billing_details" TO app_user;
-- The PAN's ciphertext is never read back.
GRANT SELECT (id, organization_id, user_id, event_id, legal_name, address_line1,
  address_line2, city, state_code, postcode, gstin, pan_hint, billing_email,
  updated_by, created_at, updated_at)
  ON "billing_details" TO app_user;

CREATE POLICY "billing_details_select" ON "billing_details" FOR SELECT TO app_user
  USING (app.edits_payouts(organization_id, user_id, event_id));
CREATE POLICY "billing_details_insert" ON "billing_details" FOR INSERT TO app_user
  WITH CHECK (app.edits_payouts(organization_id, user_id, event_id));
CREATE POLICY "billing_details_update" ON "billing_details" FOR UPDATE TO app_user
  USING (app.edits_payouts(organization_id, user_id, event_id))
  WITH CHECK (app.edits_payouts(organization_id, user_id, event_id));
CREATE POLICY "billing_details_delete" ON "billing_details" FOR DELETE TO app_user
  USING (event_id IS NOT NULL AND app.edits_payouts(NULL, NULL, event_id));

CREATE FUNCTION app.stamp_billing_details() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Back to the default; not logged when the event itself is going.
    IF EXISTS (SELECT 1 FROM public.events WHERE id = OLD.event_id) THEN
      INSERT INTO public.audit_log (event_id, action, target_id, details)
        VALUES (OLD.event_id, 'billing_details.reset', OLD.id::text,
                jsonb_build_object('legal_name', OLD.legal_name));
    END IF;
    RETURN OLD;
  END IF;
  NEW.updated_by := app.current_user_id();
  NEW.updated_at := now();
  IF TG_OP = 'INSERT' THEN NEW.created_at := now(); END IF;
  INSERT INTO public.audit_log (organization_id, event_id, action, target_id, details)
    VALUES (NEW.organization_id, NEW.event_id,
            CASE TG_OP WHEN 'INSERT' THEN 'billing_details.add'
              ELSE 'billing_details.change' END,
            NEW.id::text,
            jsonb_build_object('legal_name', NEW.legal_name,
              'gstin', NEW.gstin, 'pan', NEW.pan_hint,
              'user_id', NEW.user_id));
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.stamp_billing_details() FROM PUBLIC;
CREATE TRIGGER billing_details_stamp
  BEFORE INSERT OR UPDATE OR DELETE ON "billing_details"
  FOR EACH ROW EXECUTE FUNCTION app.stamp_billing_details();

-- The billing details an event goes by: its own if set, otherwise its
-- organization's, or its host's own.
CREATE FUNCTION app.event_billing_details(target uuid)
  RETURNS SETOF public.billing_details
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT b.* FROM public.events e
    JOIN public.billing_details b
      ON b.event_id = e.id
      OR (e.organization_id IS NOT NULL AND b.organization_id = e.organization_id)
      OR (e.organization_id IS NULL AND b.user_id = e.host_user_id)
    WHERE e.id = target
    ORDER BY b.event_id IS NULL
    LIMIT 1
  $$;
REVOKE ALL ON FUNCTION app.event_billing_details(uuid) FROM PUBLIC;

-- What the Finance page shows of them, to anyone with the event's finance
-- access. source: event (its own), organization or host (the default).
CREATE FUNCTION app.event_billing_hint(target uuid)
  RETURNS TABLE (source text, legal_name text, address_line1 text,
                 address_line2 text, city text, state_code text, postcode text,
                 gstin text, pan_hint text, billing_email text,
                 updated_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT CASE WHEN b.event_id IS NOT NULL THEN 'event'
             WHEN b.organization_id IS NOT NULL THEN 'organization'
             ELSE 'host' END,
           b.legal_name, b.address_line1, b.address_line2, b.city,
           b.state_code, b.postcode, b.gstin, b.pan_hint, b.billing_email,
           b.updated_at
    FROM app.event_billing_details(target) b
    WHERE app.finance_access(target)
  $$;
REVOKE ALL ON FUNCTION app.event_billing_hint(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.event_billing_hint(uuid) TO app_user;

-- ---------------------------------------------------------------------------
-- Withdrawals
-- ---------------------------------------------------------------------------

CREATE TABLE "withdrawals" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "event_id" uuid NOT NULL,
  "requested_by" uuid,
  -- The same key twice is the same request: a double press makes one.
  "idempotency_key" text NOT NULL,
  -- The whole balance when asked, worked out by the database.
  "amount_minor" bigint NOT NULL,
  "currency" text NOT NULL,
  "method" text NOT NULL,
  "holder_name" text NOT NULL,
  "ifsc" text,
  "destination_hint" text NOT NULL,
  "destination_secret" text NOT NULL,
  "destination_fingerprint" text NOT NULL,
  "pan_hint" text NOT NULL,
  "pan_secret" text NOT NULL,
  -- Somewhere other than the saved payout details: held, and its owners
  -- told, before it can be paid.
  "new_destination" boolean NOT NULL,
  "held_until" timestamptz,
  -- requested, paid, rejected or cancelled
  "status" text NOT NULL DEFAULT 'requested',
  "utr" text,
  "reason" text,
  "decided_by" uuid,
  "decided_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT "withdrawals_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "withdrawals_event_fkey" FOREIGN KEY ("event_id")
    REFERENCES "events" ("id") ON DELETE RESTRICT,
  CONSTRAINT "withdrawals_requested_by_fkey" FOREIGN KEY ("requested_by")
    REFERENCES "users" ("id") ON DELETE SET NULL,
  CONSTRAINT "withdrawals_decided_by_fkey" FOREIGN KEY ("decided_by")
    REFERENCES "users" ("id") ON DELETE SET NULL,
  CONSTRAINT "withdrawals_key" CHECK (idempotency_key ~ '^[A-Za-z0-9_-]{16,64}$'),
  CONSTRAINT "withdrawals_amount" CHECK (amount_minor > 0),
  CONSTRAINT "withdrawals_currency" CHECK (currency = 'INR'),
  CONSTRAINT "withdrawals_method" CHECK (method IN ('bank', 'upi')),
  CONSTRAINT "withdrawals_ifsc" CHECK (
    CASE method
      WHEN 'bank' THEN ifsc IS NOT NULL AND ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'
      ELSE ifsc IS NULL
    END),
  CONSTRAINT "withdrawals_holder" CHECK (length(holder_name) BETWEEN 1 AND 120),
  CONSTRAINT "withdrawals_lengths" CHECK (
    length(destination_hint) BETWEEN 1 AND 40
    AND length(pan_hint) BETWEEN 1 AND 20
    AND length(destination_secret) BETWEEN 1 AND 1000
    AND length(pan_secret) BETWEEN 1 AND 1000
    AND destination_fingerprint ~ '^[A-Za-z0-9_-]{43}$'),
  CONSTRAINT "withdrawals_hold" CHECK (new_destination = (held_until IS NOT NULL)),
  CONSTRAINT "withdrawals_status" CHECK (
    status IN ('requested', 'paid', 'rejected', 'cancelled')),
  CONSTRAINT "withdrawals_paid" CHECK (
    (status = 'paid') = (utr IS NOT NULL)
    AND (utr IS NULL OR utr ~ '^[A-Za-z0-9]{6,35}$')),
  CONSTRAINT "withdrawals_rejected" CHECK (
    (status = 'rejected') = (reason IS NOT NULL)
    AND (reason IS NULL OR length(reason) BETWEEN 1 AND 500)),
  CONSTRAINT "withdrawals_decided" CHECK (
    (status = 'requested') = (decided_at IS NULL))
);
CREATE UNIQUE INDEX "withdrawals_idempotency_key_key"
  ON "withdrawals" ("idempotency_key");
-- One open request per event at a time.
CREATE UNIQUE INDEX "withdrawals_one_open"
  ON "withdrawals" ("event_id") WHERE status = 'requested';
CREATE INDEX "withdrawals_event_id_created_at_idx"
  ON "withdrawals" ("event_id", "created_at" DESC);
-- The admin's queue: open requests, oldest first.
CREATE INDEX "withdrawals_open_idx"
  ON "withdrawals" ("created_at") WHERE status = 'requested';

ALTER TABLE "withdrawals" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "withdrawals" FROM PUBLIC;
-- Read by those with the event's finance access, and by platform admins;
-- written only through the functions below.
GRANT SELECT ON "withdrawals" TO app_user;
CREATE POLICY "withdrawals_select" ON "withdrawals" FOR SELECT TO app_user
  USING (app.finance_access(event_id) OR app.is_platform_admin());

-- ---------------------------------------------------------------------------
-- The ledger: a payout is money movement too
--
-- A paid withdrawal writes two rows that sum to zero: organizer_payable
-- +amount (what they are owed goes down) and payout_sent -amount (money
-- leaving MakeMyEvent's account). A row belongs to an order or to a
-- withdrawal, never both.
-- ---------------------------------------------------------------------------

ALTER TABLE "ledger_entries"
  ALTER COLUMN "order_id" DROP NOT NULL,
  ADD COLUMN "withdrawal_id" uuid,
  ADD CONSTRAINT "ledger_entries_withdrawal_fkey" FOREIGN KEY ("withdrawal_id")
    REFERENCES "withdrawals" ("id") ON DELETE RESTRICT,
  ADD CONSTRAINT "ledger_entries_source" CHECK (
    (order_id IS NULL) <> (withdrawal_id IS NULL)),
  DROP CONSTRAINT "ledger_entries_account",
  ADD CONSTRAINT "ledger_entries_account" CHECK (account IN (
    'cashfree_receivable', 'gateway_fee', 'platform_fee', 'organizer_payable',
    'payout_sent'));
CREATE INDEX "ledger_entries_withdrawal_id_idx" ON "ledger_entries" ("withdrawal_id");

-- ---------------------------------------------------------------------------
-- The rules, in one place
-- ---------------------------------------------------------------------------

-- The payout details an event's money goes to: its own if set, otherwise
-- its organization's, or its host's own.
CREATE FUNCTION app.event_payout_details(target uuid)
  RETURNS SETOF public.payout_details
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT d.* FROM public.events e
    JOIN public.payout_details d
      ON d.event_id = e.id
      OR (e.organization_id IS NOT NULL AND d.organization_id = e.organization_id)
      OR (e.organization_id IS NULL AND d.user_id = e.host_user_id)
    WHERE e.id = target
    ORDER BY d.event_id IS NULL
    LIMIT 1
  $$;
REVOKE ALL ON FUNCTION app.event_payout_details(uuid) FROM PUBLIC;

-- Who hears that an event's own payout details changed: its host and its
-- organization's owner. For those with the event's finance access.
CREATE FUNCTION app.event_payout_contacts(target uuid) RETURNS text[]
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT array_agg(DISTINCT u.email) FILTER (WHERE u.email IS NOT NULL)
    FROM public.events e
    LEFT JOIN public.organizations o ON o.id = e.organization_id
    JOIN public.users u ON u.id IN (e.host_user_id, o.owner_user_id)
    WHERE e.id = target AND app.finance_access(target)
  $$;
REVOKE ALL ON FUNCTION app.event_payout_contacts(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.event_payout_contacts(uuid) TO app_user;

-- Whether the event's workspace (its organization, or its host's own
-- events) has been paid out before: the first wait is longer.
CREATE FUNCTION app.paid_out_before(target uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM public.events e
      JOIN public.events other
        ON (e.organization_id IS NOT NULL AND other.organization_id = e.organization_id)
        OR (e.organization_id IS NULL AND other.organization_id IS NULL
            AND other.host_user_id = e.host_user_id)
      JOIN public.withdrawals w ON w.event_id = other.id AND w.status = 'paid'
      WHERE e.id = target)
  $$;

-- When a withdrawal opens: 3 days after the event ends for a first payout,
-- 1 day after that (packages/core finance.ts, WITHDRAWAL_WAIT_HOURS).
CREATE FUNCTION app.withdrawal_opens_at(target uuid) RETURNS timestamptz
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT coalesce(e.ends_at, e.starts_at)
      + CASE WHEN app.paid_out_before(e.id) THEN interval '24 hours'
          ELSE interval '72 hours' END
    FROM public.events e WHERE e.id = target
  $$;

-- What the organizer is owed and not yet paid: paid orders' shares, less
-- paid withdrawals.
CREATE FUNCTION app.withdrawable(target uuid) RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT coalesce((SELECT sum(organizer_share_minor) FROM public.orders
                     WHERE event_id = target AND status = 'paid'), 0)
         - coalesce((SELECT sum(amount_minor) FROM public.withdrawals
                     WHERE event_id = target AND status = 'paid'), 0)
  $$;

REVOKE ALL ON FUNCTION app.paid_out_before(uuid), app.withdrawal_opens_at(uuid),
  app.withdrawable(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.paid_out_before(uuid), app.withdrawal_opens_at(uuid),
  app.withdrawable(uuid) TO app_user;

-- Asks to withdraw the event's whole balance: to its saved payout details
-- (use_saved), or to a destination the app has encrypted and passes in.
-- Every rule is checked here, under a lock on the event, and the amount is
-- the database's own. A key already used returns that request again.
-- Refusals are raised as "withdraw: <reason>".
CREATE FUNCTION app.request_withdrawal(
  target uuid, key text, use_saved boolean, p_method text, p_holder text,
  p_ifsc text, p_hint text, p_secret text, p_fingerprint text,
  p_pan_hint text, p_pan_secret text)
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
    new_destination, held_until)
  VALUES (target, app.current_user_id(), key, amount, 'INR', p_method, p_holder,
    p_ifsc, p_hint, p_secret, p_fingerprint, p_pan_hint, p_pan_secret, is_new,
    CASE WHEN is_new THEN now() + interval '72 hours' END)
  RETURNING id INTO new_id;

  INSERT INTO public.audit_log (event_id, action, target_id, details)
    VALUES (target, 'withdrawal.request', new_id::text,
            jsonb_build_object('amount_minor', amount, 'method', p_method,
              'destination', p_hint, 'new_destination', is_new));
  RETURN new_id;
END
$$;
REVOKE ALL ON FUNCTION app.request_withdrawal(uuid, text, boolean, text, text,
  text, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.request_withdrawal(uuid, text, boolean, text,
  text, text, text, text, text, text, text) TO app_user;

-- Withdraws a request not yet paid: anyone with the event's finance access
-- (the owner, told of a new destination, most of all).
CREATE FUNCTION app.cancel_withdrawal(target uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  w public.withdrawals;
BEGIN
  SELECT * INTO w FROM public.withdrawals WHERE id = target FOR UPDATE;
  IF w.id IS NULL OR NOT app.finance_access(w.event_id) THEN
    RAISE EXCEPTION 'withdraw: not allowed' USING ERRCODE = '42501';
  END IF;
  IF w.status <> 'requested' THEN
    RAISE EXCEPTION 'withdraw: decided';
  END IF;
  UPDATE public.withdrawals
     SET status = 'cancelled', decided_by = app.current_user_id(),
         decided_at = now(), updated_at = now()
   WHERE id = target;
  INSERT INTO public.audit_log (event_id, action, target_id, details)
    VALUES (w.event_id, 'withdrawal.cancel', target::text,
            jsonb_build_object('amount_minor', w.amount_minor));
END
$$;
REVOKE ALL ON FUNCTION app.cancel_withdrawal(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.cancel_withdrawal(uuid) TO app_user;

-- MakeMyEvent sent the money: marked paid with the bank's reference, and
-- written to the ledger. Only a platform admin, and not while held.
CREATE FUNCTION app.pay_withdrawal(target uuid, p_utr text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  w public.withdrawals;
BEGIN
  IF NOT app.is_platform_admin() THEN
    RAISE EXCEPTION 'withdraw: not allowed' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO w FROM public.withdrawals WHERE id = target FOR UPDATE;
  IF w.id IS NULL THEN
    RAISE EXCEPTION 'withdraw: not found';
  END IF;
  IF w.status <> 'requested' THEN
    RAISE EXCEPTION 'withdraw: decided';
  END IF;
  IF w.held_until IS NOT NULL AND w.held_until > now() THEN
    RAISE EXCEPTION 'withdraw: held';
  END IF;
  UPDATE public.withdrawals
     SET status = 'paid', utr = upper(p_utr), decided_by = app.current_user_id(),
         decided_at = now(), updated_at = now()
   WHERE id = target;
  INSERT INTO public.ledger_entries (withdrawal_id, event_id, account, amount_minor, currency)
  VALUES (w.id, w.event_id, 'organizer_payable', w.amount_minor, w.currency),
         (w.id, w.event_id, 'payout_sent', -w.amount_minor, w.currency);
  INSERT INTO public.audit_log (event_id, action, target_id, details)
    VALUES (w.event_id, 'withdrawal.pay', target::text,
            jsonb_build_object('amount_minor', w.amount_minor, 'utr', upper(p_utr)));
END
$$;

-- MakeMyEvent will not pay it, and says why.
CREATE FUNCTION app.reject_withdrawal(target uuid, p_reason text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  w public.withdrawals;
BEGIN
  IF NOT app.is_platform_admin() THEN
    RAISE EXCEPTION 'withdraw: not allowed' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO w FROM public.withdrawals WHERE id = target FOR UPDATE;
  IF w.id IS NULL THEN
    RAISE EXCEPTION 'withdraw: not found';
  END IF;
  IF w.status <> 'requested' THEN
    RAISE EXCEPTION 'withdraw: decided';
  END IF;
  UPDATE public.withdrawals
     SET status = 'rejected', reason = p_reason,
         decided_by = app.current_user_id(), decided_at = now(),
         updated_at = now()
   WHERE id = target;
  INSERT INTO public.audit_log (event_id, action, target_id, details)
    VALUES (w.event_id, 'withdrawal.reject', target::text,
            jsonb_build_object('amount_minor', w.amount_minor, 'reason', p_reason));
END
$$;

-- A platform admin opens a request's full details to send the money: the
-- ciphertexts, for the app to decrypt, and an audit line each time.
CREATE FUNCTION app.reveal_withdrawal(target uuid)
  RETURNS TABLE (destination_secret text, pan_secret text)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  w public.withdrawals;
BEGIN
  IF NOT app.is_platform_admin() THEN
    RAISE EXCEPTION 'withdraw: not allowed' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO w FROM public.withdrawals WHERE id = target;
  IF w.id IS NULL THEN
    RAISE EXCEPTION 'withdraw: not found';
  END IF;
  INSERT INTO public.audit_log (event_id, action, target_id, details)
    VALUES (w.event_id, 'withdrawal.reveal', target::text, '{}');
  RETURN QUERY SELECT w.destination_secret, w.pan_secret;
END
$$;

REVOKE ALL ON FUNCTION app.pay_withdrawal(uuid, text),
  app.reject_withdrawal(uuid, text), app.reveal_withdrawal(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.pay_withdrawal(uuid, text),
  app.reject_withdrawal(uuid, text), app.reveal_withdrawal(uuid) TO app_user;

-- What the Finance page shows of the saved destination: hints only, to
-- anyone with the event's finance access (who may not manage the details).
-- source: event (its own), organization or host (the default).
CREATE FUNCTION app.event_payout_hint(target uuid)
  RETURNS TABLE (source text, method text, holder_name text, ifsc text,
                 destination_hint text, updated_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT CASE WHEN d.event_id IS NOT NULL THEN 'event'
             WHEN d.organization_id IS NOT NULL THEN 'organization'
             ELSE 'host' END,
           d.method, d.holder_name, d.ifsc, d.destination_hint, d.updated_at
    FROM app.event_payout_details(target) d
    WHERE app.finance_access(target)
  $$;
REVOKE ALL ON FUNCTION app.event_payout_hint(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.event_payout_hint(uuid) TO app_user;

-- Who hears about a withdrawal: the event's host, its organization's
-- owner and whoever asked. For those with the event's finance access, or a
-- platform admin deciding it.
CREATE FUNCTION app.withdrawal_recipients(target uuid) RETURNS text[]
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT array_agg(DISTINCT u.email) FILTER (WHERE u.email IS NOT NULL)
    FROM public.withdrawals w
    JOIN public.events e ON e.id = w.event_id
    LEFT JOIN public.organizations o ON o.id = e.organization_id
    JOIN public.users u
      ON u.id IN (e.host_user_id, o.owner_user_id, w.requested_by)
    WHERE w.id = target
      AND (app.finance_access(w.event_id) OR app.is_platform_admin())
  $$;
REVOKE ALL ON FUNCTION app.withdrawal_recipients(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.withdrawal_recipients(uuid) TO app_user;

-- The admin page's list: every open request, oldest first, then the last
-- 50 decided. With the event, its organization and who asked; hints only.
-- For platform admins alone.
CREATE FUNCTION app.admin_withdrawals()
  RETURNS TABLE (id uuid, event_id uuid, event_title text, event_slug text,
    organization_name text, requested_by_email text, amount_minor bigint,
    method text, holder_name text, ifsc text, destination_hint text,
    pan_hint text, new_destination boolean, held_until timestamptz,
    status text, utr text, reason text, created_at timestamptz,
    decided_at timestamptz)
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
         w.reason, w.created_at, w.decided_at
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
         w.reason, w.created_at, w.decided_at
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

-- The secrets stay out of every ordinary read: a person with finance access
-- sees hints, and only a platform admin's reveal returns the ciphertext.
REVOKE SELECT ON "withdrawals" FROM app_user;
GRANT SELECT (id, event_id, requested_by, amount_minor, currency, method,
  holder_name, ifsc, destination_hint, new_destination, held_until, status,
  utr, reason, decided_by, decided_at, created_at, updated_at)
  ON "withdrawals" TO app_user;
REVOKE SELECT ON "payout_details" FROM app_user;
GRANT SELECT (id, organization_id, user_id, event_id, method, holder_name, ifsc,
  destination_hint, destination_fingerprint, updated_by, created_at,
  updated_at)
  ON "payout_details" TO app_user;

-- Supabase's API roles get nothing, as with every other table.
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.payout_details, public.billing_details, public.withdrawals, public.platform_admins FROM %I', r);
    END IF;
  END LOOP;
END
$$;
