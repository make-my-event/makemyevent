-- ---------------------------------------------------------------------------
-- Group booking
--
-- A ticket with group booking on lets one person book several places at
-- once, up to its max_per_person ("Most per booking" in Tickets). Off
-- (max_per_person NULL), a booking is one place, as before.
--
-- The buyer fills the form once (Eventbrite's "ticket buyer" order form).
-- Each place is its own registration with its own ticket code and QR, all
-- in the buyer's name and email, so each can be forwarded and checked in on
-- its own. The places of one booking share booking_id and are numbered by
-- booking_seat; the form's answers are on seat 1 only, since they are the
-- buyer's. One booking per email, as one place per email was.
--
-- A paid booking is one order with a quantity: the price and both fees are
-- the ticket's, times the quantity (₹5 per ticket, as if booked one by one),
-- and it holds that many places while the guest pays.
-- ---------------------------------------------------------------------------

ALTER TABLE "registrations"
  ADD COLUMN "booking_id" uuid,
  ADD COLUMN "booking_seat" smallint,
  ADD CONSTRAINT "registrations_booking" CHECK (
    (booking_id IS NULL) = (booking_seat IS NULL)
    AND booking_seat BETWEEN 1 AND 50);

CREATE INDEX "registrations_booking_id_idx" ON "registrations" ("booking_id");

ALTER TABLE "orders"
  ADD COLUMN "quantity" integer NOT NULL DEFAULT 1,
  ADD CONSTRAINT "orders_quantity" CHECK (quantity BETWEEN 1 AND 50),
  DROP CONSTRAINT "orders_amounts",
  -- price_minor is one ticket's; the money adds up for the quantity.
  ADD CONSTRAINT "orders_amounts" CHECK (
    price_minor BETWEEN 1000 AND 100000000
    AND gateway_fee_minor >= 0 AND platform_fee_minor >= 0
    AND organizer_share_minor > 0
    AND total_minor = gateway_fee_minor + platform_fee_minor + organizer_share_minor
    AND CASE fee_paid_by
      WHEN 'guest' THEN organizer_share_minor = price_minor * quantity
      ELSE total_minor = price_minor * quantity
    END);

-- A pending order holds as many places as it is for.
CREATE OR REPLACE FUNCTION app.held_places(p_event uuid, p_ticket uuid)
  RETURNS TABLE (ticket_held bigint, event_held bigint)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT coalesce(sum(o.quantity) FILTER (WHERE o.ticket_type_id = p_ticket), 0)::bigint,
           coalesce(sum(o.quantity), 0)::bigint
      FROM public.orders o
     WHERE o.event_id = p_event AND o.status = 'pending'
       AND o.expires_at > now()
  $$;

-- Whether p_quantity places may be booked together on this ticket, and are
-- free: 'registration: too many' over the ticket's limit per booking;
-- 'registration: only N left' when fewer are free than asked for (but some
-- are); 'event full' / 'ticket full' when none are. Holds included. The
-- caller holds the event's lock.
CREATE FUNCTION app.check_booking_size(ev public.events, tk public.ticket_types,
  p_quantity integer)
  RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  holds record;
  ticket_left bigint;
  event_left bigint;
  most bigint;
BEGIN
  IF p_quantity IS NULL OR p_quantity < 1 THEN
    RAISE EXCEPTION 'registration: bad input' USING ERRCODE = 'P0001';
  END IF;
  IF p_quantity > coalesce(tk.max_per_person, 1) THEN
    RAISE EXCEPTION 'registration: too many' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO holds FROM app.held_places(ev.id, tk.id);
  ticket_left := tk.capacity - tk.registered_count - holds.ticket_held;
  SELECT ev.capacity - coalesce(sum(t.registered_count), 0) - holds.event_held
    INTO event_left
    FROM public.ticket_types t WHERE t.event_id = ev.id;
  IF event_left IS NOT NULL AND event_left <= 0 THEN
    RAISE EXCEPTION 'event full' USING ERRCODE = '23514';
  END IF;
  IF ticket_left IS NOT NULL AND ticket_left <= 0 THEN
    RAISE EXCEPTION 'ticket full' USING ERRCODE = '23514';
  END IF;
  most := least(ticket_left, event_left);
  IF most IS NOT NULL AND p_quantity > most THEN
    RAISE EXCEPTION 'registration: only % left', most USING ERRCODE = 'P0001';
  END IF;
END
$$;

REVOKE ALL ON FUNCTION app.check_booking_size(public.events, public.ticket_types,
  integer) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- Free tickets: app.register_self, now for p_quantity places
--
-- Returns one row per place, seat order. An email that already has a place
-- gets outcome 'exists' with every place of its booking (send_pass on all of
-- them, or none, as before). The waiting list is one place at a time.
-- ---------------------------------------------------------------------------

DROP FUNCTION app.register_self(uuid, uuid, text, text, jsonb, boolean);

CREATE FUNCTION app.register_self(
  p_event uuid,
  p_ticket uuid,
  p_name text,
  p_email text,
  p_answers jsonb,
  p_waitlist boolean,
  p_quantity integer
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
  resend boolean;
  booking uuid;
  seat integer;
  new_id uuid;
  new_code text;
  owner uuid;
BEGIN
  IF length(name_clean) NOT BETWEEN 1 AND 120
     OR length(email_clean) NOT BETWEEN 3 AND 254
     OR email_clean !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$'
     OR p_answers IS NULL OR jsonb_typeof(p_answers) <> 'array'
     OR jsonb_array_length(p_answers) > 60
     OR p_waitlist IS NULL
     OR p_quantity IS NULL OR p_quantity NOT BETWEEN 1 AND 50
     OR (p_waitlist AND p_quantity <> 1) THEN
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
   ORDER BY r.created_at, r.booking_seat NULLS FIRST
   LIMIT 1;
  IF FOUND THEN
    resend := held.status = 'confirmed' AND (
      held.ticket_sent_at IS NULL
      OR held.ticket_sent_at < now() - interval '1 minute');
    IF resend THEN
      UPDATE public.registrations r SET ticket_sent_at = now()
       WHERE r.id = held.id
          OR (held.booking_id IS NOT NULL AND r.booking_id = held.booking_id
              AND r.status = 'confirmed');
    END IF;
    RETURN QUERY
      SELECT r.id, r.ticket_code, 'exists'::text, resend
        FROM public.registrations r
       WHERE r.id = held.id
          OR (held.booking_id IS NOT NULL AND r.booking_id = held.booking_id
              AND r.status = 'confirmed')
       ORDER BY r.booking_seat NULLS FIRST;
    RETURN;
  END IF;

  PERFORM app.check_answers(p_event, p_answers);
  IF NOT p_waitlist THEN
    PERFORM app.check_booking_size(ev, tk, p_quantity);
  END IF;

  SELECT u.id INTO owner FROM public.users u
   WHERE u.id = app.current_user_id() AND u.email = email_clean;

  IF p_quantity > 1 THEN
    booking := gen_random_uuid();
  END IF;
  FOR seat IN 1..p_quantity LOOP
    INSERT INTO public.registrations
      (event_id, ticket_type_id, user_id, attendee_name, attendee_email,
       status, source, ticket_sent_at, booking_id, booking_seat)
    VALUES
      (p_event, p_ticket, owner, name_clean, email_clean,
       CASE WHEN p_waitlist THEN 'waitlisted' ELSE 'confirmed' END, 'self',
       CASE WHEN p_waitlist THEN NULL ELSE now() END,
       booking, CASE WHEN booking IS NULL THEN NULL ELSE seat END)
    RETURNING id, registrations.ticket_code INTO new_id, new_code;

    -- The answers are the buyer's: on the first place only.
    IF seat = 1 THEN
      INSERT INTO public.registration_answers
        (registration_id, event_id, field_id, value, other_text)
      SELECT new_id, p_event, a.field_id, a.value, a.other_text
        FROM jsonb_to_recordset(p_answers) AS a(field_id uuid, value jsonb, other_text text);
    END IF;

    RETURN QUERY SELECT new_id, new_code,
      CASE WHEN p_waitlist THEN 'waitlisted' ELSE 'registered' END,
      NOT p_waitlist;
  END LOOP;
END
$$;

REVOKE ALL ON FUNCTION app.register_self(uuid, uuid, text, text, jsonb, boolean,
  integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.register_self(uuid, uuid, text, text, jsonb,
  boolean, integer) TO app_user;

-- ---------------------------------------------------------------------------
-- Paid tickets: app.begin_checkout, now for p_quantity places
--
-- As before, with the amounts for the quantity. A live order for the same
-- email, name and phone is resumed when it is for the same number of
-- places; for another number, it is let go and a new one made, so the
-- guest can change their mind without waiting out the hold.
-- ---------------------------------------------------------------------------

DROP FUNCTION app.begin_checkout(uuid, uuid, text, text, jsonb);

CREATE FUNCTION app.begin_checkout(
  p_event uuid,
  p_ticket uuid,
  p_name text,
  p_email text,
  p_answers jsonb,
  p_quantity integer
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
  resend boolean;
  pending public.orders%ROWTYPE;
  phone_field uuid;
  phone text;
  fee record;
  share bigint;
  total bigint;
  owner uuid;
  new_order public.orders%ROWTYPE;
BEGIN
  IF length(name_clean) NOT BETWEEN 1 AND 120
     OR length(email_clean) NOT BETWEEN 3 AND 254
     OR email_clean !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$'
     OR p_quantity IS NULL OR p_quantity NOT BETWEEN 1 AND 50 THEN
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

  -- One booking per email, as register_self.
  SELECT * INTO held FROM public.registrations r
   WHERE r.event_id = p_event AND r.attendee_email = email_clean
     AND r.status <> 'cancelled'
   ORDER BY r.created_at, r.booking_seat NULLS FIRST
   LIMIT 1;
  IF FOUND THEN
    resend := held.status = 'confirmed' AND (
      held.ticket_sent_at IS NULL
      OR held.ticket_sent_at < now() - interval '1 minute');
    IF resend THEN
      UPDATE public.registrations r SET ticket_sent_at = now()
       WHERE r.id = held.id
          OR (held.booking_id IS NOT NULL AND r.booking_id = held.booking_id
              AND r.status = 'confirmed');
    END IF;
    RETURN QUERY
      SELECT NULL::uuid, 'exists'::text, NULL::bigint, NULL::text,
        NULL::text, NULL::timestamptz, NULL::text, r.id, r.ticket_code, resend
        FROM public.registrations r
       WHERE r.id = held.id
          OR (held.booking_id IS NOT NULL AND r.booking_id = held.booking_id
              AND r.status = 'confirmed')
       ORDER BY r.booking_seat NULLS FIRST;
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
    IF pending.quantity = p_quantity AND pending.ticket_type_id = p_ticket THEN
      RETURN QUERY SELECT pending.id, 'resumed'::text, pending.total_minor,
        pending.currency, pending.purchaser_phone, pending.expires_at,
        pending.payment_session_id, NULL::uuid, NULL::text, false;
      RETURN;
    END IF;
    -- Another number of places (or ticket): the old hold goes. Should it
    -- still be paid for, settling it gives its places if they are free, or
    -- flags it for a refund (app.settle_payment), as for any late payment.
    UPDATE public.orders SET status = 'expired' WHERE id = pending.id;
  END IF;

  PERFORM app.check_booking_size(ev, tk, p_quantity);

  -- Each ticket's fee, as if booked one by one.
  SELECT * INTO fee FROM app.paid_fee(tk.price_minor);
  IF tk.fee_paid_by = 'guest' THEN
    share := tk.price_minor * p_quantity;
    total := share + (fee.gateway + fee.platform) * p_quantity;
  ELSE
    total := tk.price_minor * p_quantity;
    share := total - (fee.gateway + fee.platform) * p_quantity;
  END IF;

  SELECT u.id INTO owner FROM public.users u
   WHERE u.id = app.current_user_id() AND u.email = email_clean;

  INSERT INTO public.orders
    (event_id, ticket_type_id, user_id, purchaser_name, purchaser_email,
     purchaser_phone, answers, currency, fee_paid_by, price_minor, quantity,
     gateway_fee_minor, platform_fee_minor, total_minor,
     organizer_share_minor, expires_at)
  VALUES
    (p_event, p_ticket, owner, name_clean, email_clean, phone, p_answers,
     ev.currency, tk.fee_paid_by, tk.price_minor, p_quantity,
     fee.gateway * p_quantity, fee.platform * p_quantity,
     total, share, now() + interval '20 minutes')
  RETURNING * INTO new_order;

  RETURN QUERY SELECT new_order.id, 'created'::text, new_order.total_minor,
    new_order.currency, new_order.purchaser_phone, new_order.expires_at,
    NULL::text, NULL::uuid, NULL::text, false;
END
$$;

REVOKE ALL ON FUNCTION app.begin_checkout(uuid, uuid, text, text, jsonb, integer)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.begin_checkout(uuid, uuid, text, text, jsonb, integer)
  TO app_user;

-- The return page also says how many places the order is for.
DROP FUNCTION app.order_summary(uuid);

CREATE FUNCTION app.order_summary(p_order uuid)
  RETURNS TABLE (status text, last_attempt text, total_minor bigint,
    currency text, expires_at timestamptz, payment_session_id text,
    registration_id uuid, event_id uuid, event_slug text, event_title text,
    ticket_name text, purchaser_email text, quantity integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT CASE WHEN o.status = 'pending' AND o.expires_at <= now()
                THEN 'expired' ELSE o.status END,
           o.last_attempt, o.total_minor, o.currency, o.expires_at,
           CASE WHEN o.status = 'pending' AND o.expires_at > now()
                THEN o.payment_session_id END,
           o.registration_id, e.id, e.slug, e.title, t.name, o.purchaser_email,
           o.quantity
      FROM public.orders o
      JOIN public.events e ON e.id = o.event_id
      JOIN public.ticket_types t ON t.id = o.ticket_type_id
     WHERE o.id = p_order
  $$;

REVOKE ALL ON FUNCTION app.order_summary(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.order_summary(uuid) TO app_user;

-- ---------------------------------------------------------------------------
-- Settling: every place of the order, or none
--
-- As before, with one row returned per place (seat order) for the pass
-- emails. The places are given together: if any can't be, none are, and
-- the order is paid_no_place, to be refunded. registration_id is seat 1;
-- the order's id is the booking's, so its places are found by booking_id.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.settle_payment(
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
  first_id uuid;
  new_id uuid;
  booking uuid;
  seat integer;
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
    IF o.registration_id IS NULL THEN
      RETURN QUERY SELECT 'already'::text, NULL::uuid, NULL::text,
        o.event_id, o.purchaser_name, o.purchaser_email, tk_name;
      RETURN;
    END IF;
    RETURN QUERY SELECT 'already'::text, r.id, r.ticket_code,
        o.event_id, o.purchaser_name, o.purchaser_email, tk_name
      FROM public.registrations r
     WHERE r.id = o.registration_id OR r.booking_id = o.id
     ORDER BY r.booking_seat NULLS FIRST;
    RETURN;
  END IF;

  -- What was paid must be exactly what was asked.
  IF p_amount_minor IS DISTINCT FROM o.total_minor
     OR p_currency IS DISTINCT FROM o.currency THEN
    RAISE EXCEPTION 'amount mismatch' USING ERRCODE = 'P0001';
  END IF;

  -- Paid first, so this order's own hold no longer counts against the places.
  UPDATE public.orders
     SET status = 'paid_no_place', paid_at = now(),
         cf_payment_id = p_cf_payment_id, last_attempt = 'SUCCESS'
   WHERE id = o.id;

  IF o.quantity > 1 THEN
    booking := o.id;
  END IF;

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
      FOR seat IN 1..o.quantity LOOP
        INSERT INTO public.registrations
          (event_id, ticket_type_id, user_id, attendee_name, attendee_email,
           status, source, ticket_sent_at, booking_id, booking_seat)
        VALUES
          (o.event_id, o.ticket_type_id, o.user_id, o.purchaser_name,
           o.purchaser_email, 'confirmed', 'paid', now(),
           booking, CASE WHEN booking IS NULL THEN NULL ELSE seat END)
        RETURNING id INTO new_id;
        IF seat = 1 THEN
          first_id := new_id;
          -- A question deleted while the guest paid takes its answer with
          -- it; it never costs them the places they paid for.
          INSERT INTO public.registration_answers
            (registration_id, event_id, field_id, value, other_text)
          SELECT new_id, o.event_id, a.field_id, a.value, a.other_text
            FROM jsonb_to_recordset(o.answers)
              AS a(field_id uuid, value jsonb, other_text text)
            JOIN public.form_fields f
              ON f.id = a.field_id AND f.event_id = o.event_id;
        END IF;
      END LOOP;
    EXCEPTION
      WHEN check_violation OR raise_exception OR foreign_key_violation THEN
        reason := SQLERRM;
        first_id := NULL;
    END;
  END IF;

  IF first_id IS NOT NULL THEN
    UPDATE public.orders SET status = 'paid', registration_id = first_id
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
    CASE WHEN first_id IS NULL THEN 'order.paid_no_place' ELSE 'order.paid' END,
    o.id::text,
    jsonb_build_object('cf_payment_id', p_cf_payment_id,
      'total_minor', o.total_minor, 'currency', o.currency,
      'quantity', o.quantity, 'registration', first_id, 'reason', reason));

  IF first_id IS NULL THEN
    RETURN QUERY SELECT 'no_place'::text, NULL::uuid, NULL::text,
      o.event_id, o.purchaser_name, o.purchaser_email, tk_name;
    RETURN;
  END IF;
  RETURN QUERY SELECT 'paid'::text, r.id, r.ticket_code,
      o.event_id, o.purchaser_name, o.purchaser_email, tk_name
    FROM public.registrations r
   WHERE r.id = first_id OR (booking IS NOT NULL AND r.booking_id = booking)
   ORDER BY r.booking_seat NULLS FIRST;
END
$$;
