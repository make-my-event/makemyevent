-- Paid tickets, paid for through Cashfree.
--
-- A guest's checkout takes a place on hold (an order, pending), the guest
-- pays on Cashfree's own page, and only Cashfree's own record of the order,
-- read by the server with its secret key, turns it into a confirmed
-- registration (apps/web lib/settle-order.ts; asked by the verified webhook,
-- the return page and a scheduled sync). Nothing the browser sends, and
-- nothing on its way back from Cashfree, confirms a payment.
--
--   orders           one ticket for one person: who, what, and the amounts,
--                    worked out here from the ticket, never sent
--   payment_events   every verified webhook, once (its body's hash is the key)
--   ledger_entries   append-only money movement for each paid order
--
-- The web app's user traffic runs as app_user and can only start a checkout.
-- Confirming one needs app_payments, a role only the settling code takes,
-- once Cashfree's API has said the order is paid.

-- ---------------------------------------------------------------------------
-- The payments role
--
-- No rights but EXECUTE on the functions below. The app's login may switch
-- to it, as it does to app_user, and holds none of its rights until it does.
-- ---------------------------------------------------------------------------

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_payments') THEN
    CREATE ROLE app_payments NOLOGIN;
  END IF;
END
$$;

GRANT app_payments TO CURRENT_USER;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_login') THEN
    GRANT app_payments TO app_login WITH INHERIT FALSE, SET TRUE, ADMIN FALSE;
  END IF;
END
$$;
GRANT USAGE ON SCHEMA app TO app_payments;

-- ---------------------------------------------------------------------------
-- Paid tickets
-- ---------------------------------------------------------------------------

ALTER TABLE "ticket_types"
  DROP CONSTRAINT "ticket_types_free_until_payments",
  -- Who pays the fee: the guest, on top; or the organizer, from their share.
  ADD COLUMN "fee_paid_by" text NOT NULL DEFAULT 'guest',
  ADD CONSTRAINT "ticket_types_fee_paid_by"
    CHECK (fee_paid_by IN ('guest', 'organizer')),
  -- Free, or ₹10 to ₹10,00,000 (packages/core fees.ts).
  ADD CONSTRAINT "ticket_types_paid_price"
    CHECK (price_minor = 0 OR price_minor BETWEEN 1000 AND 100000000);

GRANT INSERT (fee_paid_by), UPDATE (fee_paid_by) ON "ticket_types" TO app_user;

-- The fee on a price, in paise: the same sums as feeFor() in packages/core,
-- each percentage part rounded up to the paisa. These are the ones charged.
CREATE FUNCTION app.paid_fee(price bigint)
  RETURNS TABLE (gateway bigint, platform bigint)
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog
  AS $$
    SELECT CASE WHEN price = 0 THEN 0::bigint ELSE (price * 236 + 9999) / 10000 END,
           CASE WHEN price = 0 THEN 0::bigint ELSE (price * 64 + 9999) / 10000 + 500 END
  $$;

REVOKE ALL ON FUNCTION app.paid_fee(bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.paid_fee(bigint) TO app_user;

-- The question checkout takes the buyer's mobile number from: the first
-- live, required phone question every guest sees. Cashfree needs one on each
-- order, so an event with a paid ticket must have it.
CREATE FUNCTION app.checkout_phone_field(target uuid) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT f.id FROM public.form_fields f
     WHERE f.event_id = target AND f.kind = 'phone' AND f.required
       AND f.archived_at IS NULL
       AND (f.show_if IS NULL OR f.show_if = 'null'::jsonb)
     ORDER BY f.position NULLS LAST
     LIMIT 1
  $$;

REVOKE ALL ON FUNCTION app.checkout_phone_field(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.checkout_phone_field(uuid) TO app_user;

-- Checked at commit, so a form saved in several steps, or a ticket made
-- paid in the same save that adds the question, is judged as it ends up.
CREATE FUNCTION app.paid_needs_phone() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  target uuid := coalesce(NEW.event_id, OLD.event_id);
BEGIN
  IF EXISTS (SELECT 1 FROM public.ticket_types t
              WHERE t.event_id = target AND t.price_minor > 0)
     AND app.checkout_phone_field(target) IS NULL THEN
    RAISE EXCEPTION 'paid ticket needs a phone question' USING ERRCODE = 'P0001',
      HINT = 'A paid ticket needs a required phone question that every guest sees.';
  END IF;
  RETURN NULL;
END
$$;

CREATE CONSTRAINT TRIGGER ticket_types_paid_phone
  AFTER INSERT OR UPDATE OF price_minor ON "ticket_types"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app.paid_needs_phone();

CREATE CONSTRAINT TRIGGER form_fields_paid_phone
  AFTER UPDATE OR DELETE ON "form_fields"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app.paid_needs_phone();

-- ---------------------------------------------------------------------------
-- Orders
-- ---------------------------------------------------------------------------

CREATE TABLE "orders" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "event_id" uuid NOT NULL,
  "ticket_type_id" uuid NOT NULL,
  -- Set when a signed-in account owns the purchaser's email.
  "user_id" uuid,
  "purchaser_name" text NOT NULL,
  -- Stored lowercase, as registrations.
  "purchaser_email" text NOT NULL,
  -- +digits, from the checkout phone question.
  "purchaser_phone" text NOT NULL,
  -- The form's answers, as app.register_self takes them, written to
  -- registration_answers once paid.
  "answers" jsonb NOT NULL DEFAULT '[]',
  "currency" text NOT NULL,
  "fee_paid_by" text NOT NULL,
  "price_minor" bigint NOT NULL,
  "gateway_fee_minor" bigint NOT NULL,
  "platform_fee_minor" bigint NOT NULL,
  "total_minor" bigint NOT NULL,
  "organizer_share_minor" bigint NOT NULL,
  -- pending        holding a place until expires_at
  -- paid           confirmed by Cashfree; registration_id is the place
  -- expired        the hold ran out unpaid
  -- paid_no_place  paid, but no place could be given (the hold had run out
  --                and the ticket filled, or the email got a place another
  --                way): to be refunded
  "status" text NOT NULL DEFAULT 'pending',
  "expires_at" timestamptz NOT NULL,
  -- Cashfree's, for paying again from the return page while pending.
  "payment_session_id" text,
  -- The last attempt's outcome, from the webhook: SUCCESS, FAILED or
  -- USER_DROPPED. The order stays pending after a failed attempt: the guest
  -- may try again until the hold runs out.
  "last_attempt" text,
  "cf_payment_id" text,
  "registration_id" uuid,
  "paid_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT "orders_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "orders_ticket_fkey" FOREIGN KEY ("ticket_type_id", "event_id")
    REFERENCES "ticket_types" ("id", "event_id") ON DELETE RESTRICT,
  CONSTRAINT "orders_event_fkey" FOREIGN KEY ("event_id")
    REFERENCES "events" ("id") ON DELETE RESTRICT,
  CONSTRAINT "orders_user_fkey" FOREIGN KEY ("user_id")
    REFERENCES "users" ("id") ON DELETE SET NULL,
  CONSTRAINT "orders_registration_fkey" FOREIGN KEY ("registration_id")
    REFERENCES "registrations" ("id") ON DELETE RESTRICT,
  CONSTRAINT "orders_status"
    CHECK (status IN ('pending', 'paid', 'expired', 'paid_no_place')),
  CONSTRAINT "orders_fee_paid_by" CHECK (fee_paid_by IN ('guest', 'organizer')),
  CONSTRAINT "orders_currency" CHECK (currency = 'INR'),
  CONSTRAINT "orders_name" CHECK (length(purchaser_name) BETWEEN 1 AND 120),
  CONSTRAINT "orders_email" CHECK (
    purchaser_email = lower(purchaser_email)
    AND length(purchaser_email) BETWEEN 3 AND 254),
  CONSTRAINT "orders_phone" CHECK (purchaser_phone ~ '^\+[0-9]{8,15}$'),
  CONSTRAINT "orders_answers" CHECK (
    jsonb_typeof(answers) = 'array' AND jsonb_array_length(answers) <= 60),
  -- The money adds up, whoever pays the fee.
  CONSTRAINT "orders_amounts" CHECK (
    price_minor BETWEEN 1000 AND 100000000
    AND gateway_fee_minor >= 0 AND platform_fee_minor >= 0
    AND organizer_share_minor > 0
    AND total_minor = gateway_fee_minor + platform_fee_minor + organizer_share_minor
    AND CASE fee_paid_by
      WHEN 'guest' THEN organizer_share_minor = price_minor
      ELSE total_minor = price_minor
    END),
  CONSTRAINT "orders_paid_has_place" CHECK (
    (status = 'paid') = (registration_id IS NOT NULL)),
  CONSTRAINT "orders_paid_at" CHECK (
    (status IN ('paid', 'paid_no_place')) = (paid_at IS NOT NULL
      AND cf_payment_id IS NOT NULL)),
  CONSTRAINT "orders_attempt" CHECK (
    last_attempt IS NULL OR last_attempt IN ('SUCCESS', 'FAILED', 'USER_DROPPED'))
);

CREATE UNIQUE INDEX "orders_registration_id_key" ON "orders" ("registration_id");
CREATE UNIQUE INDEX "orders_cf_payment_id_key" ON "orders" ("cf_payment_id");
-- Holds, counted in place limits: an event's pending orders still in time.
CREATE INDEX "orders_event_id_status_expires_at_idx"
  ON "orders" ("event_id", "status", "expires_at");
-- An email's live order at checkout.
CREATE INDEX "orders_event_id_purchaser_email_idx"
  ON "orders" ("event_id", "purchaser_email");
CREATE INDEX "orders_event_id_created_at_idx" ON "orders" ("event_id", "created_at" DESC);
CREATE INDEX "orders_user_id_idx" ON "orders" ("user_id");

CREATE TRIGGER orders_touch_updated_at
  BEFORE UPDATE ON "orders"
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- Read by the event's managers, and by the buyer's own account. Never
-- written directly: only through the functions below.
ALTER TABLE "orders" ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON "orders" TO app_user;
CREATE POLICY "orders_select" ON "orders" FOR SELECT TO app_user
  USING (app.manages_event(event_id) OR user_id = app.current_user_id());

-- ---------------------------------------------------------------------------
-- Payment events: each verified webhook, once
-- ---------------------------------------------------------------------------

CREATE TABLE "payment_events" (
  -- SHA-256 of the webhook's body, hex. Cashfree retries send the same body,
  -- so a retry is a duplicate key and changes nothing.
  "id" text NOT NULL,
  "type" text NOT NULL,
  "order_id" uuid,
  "payload" jsonb NOT NULL,
  "received_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "payment_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payment_events_id" CHECK (id ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "payment_events_type" CHECK (length(type) BETWEEN 1 AND 64)
);
CREATE INDEX "payment_events_order_id_idx" ON "payment_events" ("order_id");
ALTER TABLE "payment_events" ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- Ledger: append-only, one balanced set of rows per paid order
--
--   cashfree_receivable  +total     what Cashfree collected for us
--   gateway_fee          -gateway   Cashfree's charge (our estimate; reconciled
--                                   against its settlement report)
--   platform_fee         -platform  MakeMyEvent's revenue
--   organizer_payable    -share     owed to the organizer
--
-- The rows of an order sum to zero.
-- ---------------------------------------------------------------------------

CREATE TABLE "ledger_entries" (
  "id" bigint GENERATED ALWAYS AS IDENTITY,
  "order_id" uuid NOT NULL,
  "event_id" uuid NOT NULL,
  "account" text NOT NULL,
  "amount_minor" bigint NOT NULL,
  "currency" text NOT NULL,
  "at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "ledger_entries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ledger_entries_order_fkey" FOREIGN KEY ("order_id")
    REFERENCES "orders" ("id") ON DELETE RESTRICT,
  CONSTRAINT "ledger_entries_account" CHECK (account IN (
    'cashfree_receivable', 'gateway_fee', 'platform_fee', 'organizer_payable')),
  CONSTRAINT "ledger_entries_currency" CHECK (currency ~ '^[A-Z]{3}$')
);
CREATE INDEX "ledger_entries_order_id_idx" ON "ledger_entries" ("order_id");
CREATE INDEX "ledger_entries_event_id_at_idx" ON "ledger_entries" ("event_id", "at");
ALTER TABLE "ledger_entries" ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION app.ledger_is_append_only() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  RAISE EXCEPTION 'ledger entries are never changed or removed'
    USING ERRCODE = '42501';
END
$$;

CREATE TRIGGER ledger_entries_append_only
  BEFORE UPDATE OR DELETE ON "ledger_entries"
  FOR EACH ROW EXECUTE FUNCTION app.ledger_is_append_only();
CREATE TRIGGER ledger_entries_no_truncate
  BEFORE TRUNCATE ON "ledger_entries"
  FOR EACH STATEMENT EXECUTE FUNCTION app.ledger_is_append_only();

REVOKE ALL ON "payment_events", "ledger_entries" FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- Places: a pending order holds one
--
-- app.check_place_limits now counts live holds with the confirmed places, so
-- while a guest is paying, nobody else (a free registration, an invite, an
-- import) can take that place. A hold past its time counts for nothing,
-- whether or not it has been marked expired yet.
-- ---------------------------------------------------------------------------

CREATE FUNCTION app.held_places(p_event uuid, p_ticket uuid)
  RETURNS TABLE (ticket_held bigint, event_held bigint)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT count(*) FILTER (WHERE o.ticket_type_id = p_ticket),
           count(*)
      FROM public.orders o
     WHERE o.event_id = p_event AND o.status = 'pending'
       AND o.expires_at > now()
  $$;

REVOKE ALL ON FUNCTION app.held_places(uuid, uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.check_place_limits() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  moving boolean := false;
  event_limit bigint;
  event_held bigint;
  ticket_limit bigint;
  ticket_held bigint;
  holds record;
  event_over boolean;
  ticket_over boolean;
BEGIN
  IF NEW.status <> 'confirmed' THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'confirmed' THEN
    IF OLD.ticket_type_id = NEW.ticket_type_id THEN
      RETURN NULL;
    END IF;
    moving := true;
  END IF;

  SELECT t.capacity, t.registered_count INTO ticket_limit, ticket_held
    FROM public.ticket_types t WHERE t.id = NEW.ticket_type_id;
  SELECT e.capacity INTO event_limit FROM public.events e WHERE e.id = NEW.event_id;
  SELECT coalesce(sum(t.registered_count), 0) INTO event_held
    FROM public.ticket_types t WHERE t.event_id = NEW.event_id;
  SELECT * INTO holds FROM app.held_places(NEW.event_id, NEW.ticket_type_id);
  ticket_held := ticket_held + holds.ticket_held;
  event_held := event_held + holds.event_held;

  ticket_over := ticket_limit IS NOT NULL AND ticket_held > ticket_limit;
  event_over := NOT moving AND event_limit IS NOT NULL AND event_held > event_limit;
  IF NOT (ticket_over OR event_over) THEN
    RETURN NULL;
  END IF;

  IF current_setting('app.past_limits', true) IS DISTINCT FROM NEW.event_id::text
     OR NOT app.manages_event(NEW.event_id) THEN
    IF event_over THEN
      RAISE EXCEPTION 'event full' USING ERRCODE = '23514',
        HINT = format('The event is full (%s of %s).', event_limit, event_limit);
    END IF;
    RAISE EXCEPTION 'ticket full' USING ERRCODE = '23514',
      HINT = format('This ticket is full (%s of %s).', ticket_limit, ticket_limit);
  END IF;

  INSERT INTO public.audit_log (event_id, action, target_id, details)
  VALUES (NEW.event_id, 'guest.past_limit', NEW.id::text, jsonb_build_object(
    'ticket', NEW.ticket_type_id,
    'event_held', event_held,
    'event_limit', event_limit,
    'ticket_held', ticket_held,
    'ticket_limit', ticket_limit,
    'past', CASE
      WHEN event_over AND ticket_over THEN 'both'
      WHEN event_over THEN 'event'
      ELSE 'ticket'
    END));
  RETURN NULL;
END
$$;

-- ---------------------------------------------------------------------------
-- Registrations gain a source: paid
-- ---------------------------------------------------------------------------

ALTER TABLE "registrations"
  DROP CONSTRAINT "registrations_source",
  ADD CONSTRAINT "registrations_source" CHECK (
    source IN ('self', 'invite', 'bulk', 'paid'));

-- ---------------------------------------------------------------------------
-- Shared by free registration and checkout
-- ---------------------------------------------------------------------------

-- Whether anyone may take a place on this ticket now. The caller holds the
-- event's lock. Raises the refusals app.register_self documents.
CREATE FUNCTION app.registration_gate(ev public.events, tk public.ticket_types)
  RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  opens timestamptz := coalesce(ev.registration_opens_at, ev.published_at);
  closes timestamptz := coalesce(ev.registration_closes_at, ev.starts_at);
BEGIN
  IF ev.status = 'cancelled' THEN
    RAISE EXCEPTION 'registration: cancelled' USING ERRCODE = 'P0001';
  END IF;
  IF opens IS NOT NULL AND now() < opens THEN
    RAISE EXCEPTION 'registration: not open' USING ERRCODE = 'P0001';
  END IF;
  IF closes IS NOT NULL AND now() >= closes THEN
    RAISE EXCEPTION 'registration: closed' USING ERRCODE = 'P0001';
  END IF;
  IF ev.registration_paused_at IS NOT NULL THEN
    RAISE EXCEPTION 'registration: paused' USING ERRCODE = 'P0001';
  END IF;
  IF tk.closed_at IS NOT NULL THEN
    RAISE EXCEPTION 'registration: ticket closed' USING ERRCODE = 'P0001';
  END IF;
  IF tk.invite_only THEN
    RAISE EXCEPTION 'registration: invite only' USING ERRCODE = 'P0001';
  END IF;
END
$$;

-- Every answer is to a live question on this event's form, once each, and
-- no phone answer is on the event's blocklist.
CREATE FUNCTION app.check_answers(p_event uuid, p_answers jsonb)
  RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  answer_count integer;
  valid_count integer;
BEGIN
  IF p_answers IS NULL OR jsonb_typeof(p_answers) <> 'array'
     OR jsonb_array_length(p_answers) > 60 THEN
    RAISE EXCEPTION 'registration: bad input' USING ERRCODE = 'P0001';
  END IF;
  SELECT count(*), count(f.id)
    INTO answer_count, valid_count
    FROM jsonb_to_recordset(p_answers) AS a(field_id uuid, value jsonb, other_text text)
    LEFT JOIN public.form_fields f
      ON f.id = a.field_id AND f.event_id = p_event AND f.archived_at IS NULL;
  IF answer_count <> valid_count
     OR answer_count <> (
       SELECT count(DISTINCT a.field_id)
         FROM jsonb_to_recordset(p_answers) AS a(field_id uuid)
     ) THEN
    RAISE EXCEPTION 'registration: bad input' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
    SELECT 1
      FROM jsonb_to_recordset(p_answers) AS a(field_id uuid, value jsonb)
      JOIN public.form_fields f ON f.id = a.field_id AND f.kind = 'phone'
      JOIN public.blocked_contacts b
        ON b.event_id = p_event AND b.kind = 'phone'
       AND b.value = a.value #>> '{}'
  ) THEN
    RAISE EXCEPTION 'blocked contact' USING ERRCODE = 'P0001';
  END IF;
END
$$;

REVOKE ALL ON FUNCTION app.registration_gate(public.events, public.ticket_types),
  app.check_answers(uuid, jsonb) FROM PUBLIC;

-- app.register_self, as before, with its checks moved into the two above.
CREATE OR REPLACE FUNCTION app.register_self(
  p_event uuid,
  p_ticket uuid,
  p_name text,
  p_email text,
  p_answers jsonb,
  p_waitlist boolean
)
  RETURNS TABLE (registration_id uuid, ticket_code text, outcome text,
    send_pass boolean)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  ev public.events%ROWTYPE;
  tk public.ticket_types%ROWTYPE;
  name_clean text := btrim(coalesce(p_name, ''));
  email_clean text := lower(btrim(coalesce(p_email, '')));
  held public.registrations%ROWTYPE;
  new_id uuid;
  new_code text;
  owner uuid;
BEGIN
  IF length(name_clean) NOT BETWEEN 1 AND 120
     OR length(email_clean) NOT BETWEEN 3 AND 254
     OR email_clean !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$'
     OR p_answers IS NULL OR jsonb_typeof(p_answers) <> 'array'
     OR jsonb_array_length(p_answers) > 60
     OR p_waitlist IS NULL THEN
    RAISE EXCEPTION 'registration: bad input' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO ev FROM public.events e WHERE e.id = p_event FOR NO KEY UPDATE;
  IF NOT FOUND OR ev.status = 'draft' THEN
    RAISE EXCEPTION 'registration: unavailable' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO tk FROM public.ticket_types t
   WHERE t.id = p_ticket AND t.event_id = p_event;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'registration: unavailable' USING ERRCODE = 'P0001';
  END IF;

  PERFORM app.registration_gate(ev, tk);
  IF tk.price_minor <> 0 THEN
    RAISE EXCEPTION 'registration: paid' USING ERRCODE = 'P0001';
  END IF;
  IF p_waitlist AND NOT tk.waitlist_enabled THEN
    RAISE EXCEPTION 'registration: no waitlist' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO held FROM public.registrations r
   WHERE r.event_id = p_event AND r.attendee_email = email_clean
     AND r.status <> 'cancelled'
   ORDER BY r.created_at
   LIMIT 1;
  IF FOUND THEN
    IF held.status = 'confirmed' AND (
         held.ticket_sent_at IS NULL
         OR held.ticket_sent_at < now() - interval '1 minute'
       ) THEN
      UPDATE public.registrations SET ticket_sent_at = now()
       WHERE id = held.id;
      RETURN QUERY SELECT held.id, held.ticket_code, 'exists'::text, true;
    ELSE
      RETURN QUERY SELECT held.id, held.ticket_code, 'exists'::text, false;
    END IF;
    RETURN;
  END IF;

  PERFORM app.check_answers(p_event, p_answers);

  SELECT u.id INTO owner FROM public.users u
   WHERE u.id = app.current_user_id() AND u.email = email_clean;

  INSERT INTO public.registrations
    (event_id, ticket_type_id, user_id, attendee_name, attendee_email,
     status, source, ticket_sent_at)
  VALUES
    (p_event, p_ticket, owner, name_clean, email_clean,
     CASE WHEN p_waitlist THEN 'waitlisted' ELSE 'confirmed' END, 'self',
     CASE WHEN p_waitlist THEN NULL ELSE now() END)
  RETURNING id, registrations.ticket_code INTO new_id, new_code;

  INSERT INTO public.registration_answers
    (registration_id, event_id, field_id, value, other_text)
  SELECT new_id, p_event, a.field_id, a.value, a.other_text
    FROM jsonb_to_recordset(p_answers) AS a(field_id uuid, value jsonb, other_text text);

  RETURN QUERY SELECT new_id, new_code,
    CASE WHEN p_waitlist THEN 'waitlisted' ELSE 'registered' END,
    NOT p_waitlist;
END
$$;

-- ---------------------------------------------------------------------------
-- Starting a checkout
--
-- Run as the guest (app_user, signed in or a visitor). Takes the event's
-- lock, so holds and confirmations are counted one at a time, then:
--   - expires this event's holds that have run out;
--   - checks everything register_self does, and that the ticket is paid;
--   - an email with a place already gets outcome 'exists' (no order);
--   - an email with a live hold gets that same order back ('resumed'), so
--     a second click can't charge twice; but only for the same name and
--     phone ('registration: in progress' otherwise);
--   - otherwise holds a place for 20 minutes and records the order, with
--     the amounts worked out here from the ticket.
--
-- Refusals as register_self, plus:
--   registration: not paid      a free ticket: register, not this
--   registration: no phone      the event has no checkout phone question,
--                               or the answer to it is missing
--   registration: currency      the event isn't priced in INR
-- and 'event full' / 'ticket full' (SQLSTATE 23514) when no place is free,
-- holds included.
-- ---------------------------------------------------------------------------

CREATE FUNCTION app.begin_checkout(
  p_event uuid,
  p_ticket uuid,
  p_name text,
  p_email text,
  p_answers jsonb
)
  RETURNS TABLE (order_id uuid, outcome text, total_minor bigint,
    currency text, purchaser_phone text, expires_at timestamptz,
    payment_session_id text, registration_id uuid, ticket_code text,
    send_pass boolean)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  ev public.events%ROWTYPE;
  tk public.ticket_types%ROWTYPE;
  name_clean text := btrim(coalesce(p_name, ''));
  email_clean text := lower(btrim(coalesce(p_email, '')));
  held public.registrations%ROWTYPE;
  pending public.orders%ROWTYPE;
  phone_field uuid;
  phone text;
  fee record;
  share bigint;
  total bigint;
  holds record;
  ticket_taken bigint;
  event_taken bigint;
  owner uuid;
  new_order public.orders%ROWTYPE;
BEGIN
  IF length(name_clean) NOT BETWEEN 1 AND 120
     OR length(email_clean) NOT BETWEEN 3 AND 254
     OR email_clean !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' THEN
    RAISE EXCEPTION 'registration: bad input' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO ev FROM public.events e WHERE e.id = p_event FOR NO KEY UPDATE;
  IF NOT FOUND OR ev.status = 'draft' THEN
    RAISE EXCEPTION 'registration: unavailable' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO tk FROM public.ticket_types t
   WHERE t.id = p_ticket AND t.event_id = p_event;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'registration: unavailable' USING ERRCODE = 'P0001';
  END IF;

  PERFORM app.registration_gate(ev, tk);
  IF tk.price_minor = 0 THEN
    RAISE EXCEPTION 'registration: not paid' USING ERRCODE = 'P0001';
  END IF;
  IF ev.currency IS DISTINCT FROM 'INR' THEN
    RAISE EXCEPTION 'registration: currency' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.orders o SET status = 'expired'
   WHERE o.event_id = p_event AND o.status = 'pending'
     AND o.expires_at <= now();

  -- One place per email, as register_self.
  SELECT * INTO held FROM public.registrations r
   WHERE r.event_id = p_event AND r.attendee_email = email_clean
     AND r.status <> 'cancelled'
   ORDER BY r.created_at
   LIMIT 1;
  IF FOUND THEN
    IF held.status = 'confirmed' AND (
         held.ticket_sent_at IS NULL
         OR held.ticket_sent_at < now() - interval '1 minute'
       ) THEN
      UPDATE public.registrations SET ticket_sent_at = now()
       WHERE id = held.id;
      RETURN QUERY SELECT NULL::uuid, 'exists'::text, NULL::bigint, NULL::text,
        NULL::text, NULL::timestamptz, NULL::text, held.id, held.ticket_code, true;
    ELSE
      RETURN QUERY SELECT NULL::uuid, 'exists'::text, NULL::bigint, NULL::text,
        NULL::text, NULL::timestamptz, NULL::text, held.id, held.ticket_code, false;
    END IF;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.blocked_contacts b
     WHERE b.event_id = p_event AND b.kind = 'email' AND b.value = email_clean
  ) THEN
    RAISE EXCEPTION 'blocked contact' USING ERRCODE = 'P0001';
  END IF;

  PERFORM app.check_answers(p_event, p_answers);

  phone_field := app.checkout_phone_field(p_event);
  IF phone_field IS NULL THEN
    RAISE EXCEPTION 'registration: no phone' USING ERRCODE = 'P0001';
  END IF;
  SELECT a.value #>> '{}' INTO phone
    FROM jsonb_to_recordset(p_answers) AS a(field_id uuid, value jsonb)
   WHERE a.field_id = phone_field;
  IF phone IS NULL OR phone !~ '^\+[0-9]{8,15}$' THEN
    RAISE EXCEPTION 'registration: no phone' USING ERRCODE = 'P0001';
  END IF;

  -- A live order for this email: resumed only for the same name and phone,
  -- so typing someone else's email can't open their payment, which shows
  -- their phone number. Anyone else waits until it ends.
  SELECT * INTO pending FROM public.orders o
   WHERE o.event_id = p_event AND o.purchaser_email = email_clean
     AND o.status = 'pending' AND o.expires_at > now()
   ORDER BY o.created_at DESC
   LIMIT 1;
  IF FOUND THEN
    IF pending.purchaser_phone <> phone OR pending.purchaser_name <> name_clean THEN
      RAISE EXCEPTION 'registration: in progress' USING ERRCODE = 'P0001';
    END IF;
    RETURN QUERY SELECT pending.id, 'resumed'::text, pending.total_minor,
      pending.currency, pending.purchaser_phone, pending.expires_at,
      pending.payment_session_id, NULL::uuid, NULL::text, false;
    RETURN;
  END IF;

  -- A free place, holds included. The event is locked, so this count holds
  -- until commit.
  SELECT * INTO holds FROM app.held_places(p_event, p_ticket);
  ticket_taken := tk.registered_count + holds.ticket_held;
  SELECT coalesce(sum(t.registered_count), 0) + holds.event_held INTO event_taken
    FROM public.ticket_types t WHERE t.event_id = p_event;
  IF ev.capacity IS NOT NULL AND event_taken >= ev.capacity THEN
    RAISE EXCEPTION 'event full' USING ERRCODE = '23514';
  END IF;
  IF tk.capacity IS NOT NULL AND ticket_taken >= tk.capacity THEN
    RAISE EXCEPTION 'ticket full' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO fee FROM app.paid_fee(tk.price_minor);
  IF tk.fee_paid_by = 'guest' THEN
    total := tk.price_minor + fee.gateway + fee.platform;
    share := tk.price_minor;
  ELSE
    total := tk.price_minor;
    share := tk.price_minor - fee.gateway - fee.platform;
  END IF;

  SELECT u.id INTO owner FROM public.users u
   WHERE u.id = app.current_user_id() AND u.email = email_clean;

  INSERT INTO public.orders
    (event_id, ticket_type_id, user_id, purchaser_name, purchaser_email,
     purchaser_phone, answers, currency, fee_paid_by, price_minor,
     gateway_fee_minor, platform_fee_minor, total_minor,
     organizer_share_minor, expires_at)
  VALUES
    (p_event, p_ticket, owner, name_clean, email_clean, phone, p_answers,
     ev.currency, tk.fee_paid_by, tk.price_minor, fee.gateway, fee.platform,
     total, share, now() + interval '20 minutes')
  RETURNING * INTO new_order;

  RETURN QUERY SELECT new_order.id, 'created'::text, new_order.total_minor,
    new_order.currency, new_order.purchaser_phone, new_order.expires_at,
    NULL::text, NULL::uuid, NULL::text, false;
END
$$;

REVOKE ALL ON FUNCTION app.begin_checkout(uuid, uuid, text, text, jsonb)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.begin_checkout(uuid, uuid, text, text, jsonb)
  TO app_user;

-- Cashfree accepted the order: keep its session, so the guest can pay again
-- from the return page. Only for a pending order without one, so it can't
-- be swapped.
CREATE FUNCTION app.attach_payment_session(p_order uuid, p_session text)
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF p_session IS NULL OR length(p_session) NOT BETWEEN 10 AND 512 THEN
    RAISE EXCEPTION 'bad session' USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.orders SET payment_session_id = p_session
   WHERE id = p_order AND status = 'pending' AND payment_session_id IS NULL;
END
$$;

-- Cashfree refused the order: let the place go at once.
CREATE FUNCTION app.release_hold(p_order uuid)
  RETURNS void
  LANGUAGE sql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    UPDATE public.orders SET status = 'expired'
     WHERE id = p_order AND status = 'pending' AND payment_session_id IS NULL
  $$;

REVOKE ALL ON FUNCTION app.attach_payment_session(uuid, text),
  app.release_hold(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.attach_payment_session(uuid, text),
  app.release_hold(uuid) TO app_user;

-- What the return page shows, for an order id it has a signed link to.
-- Never the buyer's contact details.
CREATE FUNCTION app.order_summary(p_order uuid)
  RETURNS TABLE (status text, last_attempt text, total_minor bigint,
    currency text, expires_at timestamptz, payment_session_id text,
    registration_id uuid, event_id uuid, event_slug text, event_title text,
    ticket_name text, purchaser_email text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT CASE WHEN o.status = 'pending' AND o.expires_at <= now()
                THEN 'expired' ELSE o.status END,
           o.last_attempt, o.total_minor, o.currency, o.expires_at,
           CASE WHEN o.status = 'pending' AND o.expires_at > now()
                THEN o.payment_session_id END,
           o.registration_id, e.id, e.slug, e.title, t.name, o.purchaser_email
      FROM public.orders o
      JOIN public.events e ON e.id = o.event_id
      JOIN public.ticket_types t ON t.id = o.ticket_type_id
     WHERE o.id = p_order
  $$;

REVOKE ALL ON FUNCTION app.order_summary(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.order_summary(uuid) TO app_user;

-- ---------------------------------------------------------------------------
-- Webhooks: app_payments only
-- ---------------------------------------------------------------------------

-- Records a verified webhook. False when it was already recorded: the
-- caller then stops, since it was handled the first time.
CREATE FUNCTION app.record_payment_event(
  p_id text, p_type text, p_order uuid, p_payload jsonb
)
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  INSERT INTO public.payment_events (id, type, order_id, payload)
  VALUES (p_id, p_type, p_order, p_payload)
  ON CONFLICT (id) DO NOTHING;
  RETURN FOUND;
END
$$;

-- A payment attempt that didn't go through: noted, the hold stays, the
-- guest may try again until it runs out. A late failure never undoes a paid
-- order.
CREATE FUNCTION app.note_failed_attempt(p_order uuid, p_attempt text)
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF p_attempt NOT IN ('FAILED', 'USER_DROPPED') THEN
    RAISE EXCEPTION 'bad attempt' USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.orders SET last_attempt = p_attempt
   WHERE id = p_order AND status = 'pending';
END
$$;

-- A successful payment, confirmed by a verified webhook and by Cashfree's
-- order API. One transaction: the order is paid, the place is given, the
-- ledger is written. Run twice, the second does nothing.
--
-- Outcomes: paid (a new place: email the pass), already (handled before),
-- no_place (paid, but no place could be given: refund it). With the guest's
-- name, email and ticket, for the pass email: app_payments reads no table.
CREATE FUNCTION app.settle_payment(
  p_order uuid, p_cf_payment_id text, p_amount_minor bigint, p_currency text
)
  RETURNS TABLE (outcome text, registration_id uuid, ticket_code text,
    event_id uuid, attendee_name text, attendee_email text, ticket_name text)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  o public.orders%ROWTYPE;
  tk_name text;
  ev_status text;
  new_id uuid;
  new_code text;
  reason text;
BEGIN
  IF p_cf_payment_id IS NULL OR length(p_cf_payment_id) NOT BETWEEN 1 AND 64 THEN
    RAISE EXCEPTION 'bad payment id' USING ERRCODE = 'P0001';
  END IF;

  -- The event first, then the order: the same order as checkout and every
  -- confirmation, so they can't deadlock.
  SELECT o2.event_id INTO o.event_id FROM public.orders o2 WHERE o2.id = p_order;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'unknown order' USING ERRCODE = 'P0001';
  END IF;
  SELECT e.status INTO ev_status FROM public.events e WHERE e.id = o.event_id
    FOR NO KEY UPDATE;
  SELECT * INTO o FROM public.orders o2 WHERE o2.id = p_order FOR UPDATE;

  SELECT t.name INTO tk_name FROM public.ticket_types t WHERE t.id = o.ticket_type_id;

  IF o.status IN ('paid', 'paid_no_place') THEN
    RETURN QUERY SELECT 'already'::text, o.registration_id,
      (SELECT r.ticket_code FROM public.registrations r WHERE r.id = o.registration_id),
      o.event_id, o.purchaser_name, o.purchaser_email, tk_name;
    RETURN;
  END IF;

  -- What was paid must be exactly what was asked.
  IF p_amount_minor IS DISTINCT FROM o.total_minor
     OR p_currency IS DISTINCT FROM o.currency THEN
    RAISE EXCEPTION 'amount mismatch' USING ERRCODE = 'P0001';
  END IF;

  -- Paid first, so this order's own hold no longer counts against the place.
  UPDATE public.orders
     SET status = 'paid_no_place', paid_at = now(),
         cf_payment_id = p_cf_payment_id, last_attempt = 'SUCCESS'
   WHERE id = o.id;

  IF ev_status = 'cancelled' THEN
    reason := 'event cancelled';
  ELSIF EXISTS (
    SELECT 1 FROM public.registrations r
     WHERE r.event_id = o.event_id AND r.attendee_email = o.purchaser_email
       AND r.status <> 'cancelled'
  ) THEN
    reason := 'already registered';
  ELSE
    BEGIN
      INSERT INTO public.registrations
        (event_id, ticket_type_id, user_id, attendee_name, attendee_email,
         status, source, ticket_sent_at)
      VALUES
        (o.event_id, o.ticket_type_id, o.user_id, o.purchaser_name,
         o.purchaser_email, 'confirmed', 'paid', now())
      RETURNING id, registrations.ticket_code INTO new_id, new_code;

      -- A question deleted while the guest paid takes its answer with it;
      -- it never costs them the place they paid for.
      INSERT INTO public.registration_answers
        (registration_id, event_id, field_id, value, other_text)
      SELECT new_id, o.event_id, a.field_id, a.value, a.other_text
        FROM jsonb_to_recordset(o.answers)
          AS a(field_id uuid, value jsonb, other_text text)
        JOIN public.form_fields f
          ON f.id = a.field_id AND f.event_id = o.event_id;
    EXCEPTION
      WHEN check_violation OR raise_exception OR foreign_key_violation THEN
        reason := SQLERRM;
        new_id := NULL;
    END;
  END IF;

  IF new_id IS NOT NULL THEN
    UPDATE public.orders SET status = 'paid', registration_id = new_id
     WHERE id = o.id;
  END IF;

  INSERT INTO public.ledger_entries (order_id, event_id, account, amount_minor, currency)
  VALUES
    (o.id, o.event_id, 'cashfree_receivable', o.total_minor, o.currency),
    (o.id, o.event_id, 'gateway_fee', -o.gateway_fee_minor, o.currency),
    (o.id, o.event_id, 'platform_fee', -o.platform_fee_minor, o.currency),
    (o.id, o.event_id, 'organizer_payable', -o.organizer_share_minor, o.currency);

  INSERT INTO public.audit_log (event_id, action, target_id, details)
  VALUES (o.event_id,
    CASE WHEN new_id IS NULL THEN 'order.paid_no_place' ELSE 'order.paid' END,
    o.id::text,
    jsonb_build_object('cf_payment_id', p_cf_payment_id,
      'total_minor', o.total_minor, 'currency', o.currency,
      'registration', new_id, 'reason', reason));

  RETURN QUERY SELECT
    CASE WHEN new_id IS NULL THEN 'no_place' ELSE 'paid' END,
    new_id, new_code, o.event_id, o.purchaser_name, o.purchaser_email, tk_name;
END
$$;

REVOKE ALL ON FUNCTION app.record_payment_event(text, text, uuid, jsonb),
  app.note_failed_attempt(uuid, text),
  app.settle_payment(uuid, text, bigint, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_payment_event(text, text, uuid, jsonb),
  app.note_failed_attempt(uuid, text),
  app.settle_payment(uuid, text, bigint, text) TO app_payments;

REVOKE ALL ON FUNCTION app.paid_needs_phone(), app.held_places(uuid, uuid),
  app.ledger_is_append_only() FROM PUBLIC;
