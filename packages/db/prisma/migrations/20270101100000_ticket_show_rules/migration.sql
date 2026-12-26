-- Ticket show rules, enforced (step 4 of scratch/ticket-presentation-plan.md)
--
-- The event page hides a ticket until the one it waits for is sold out or
-- closed, and shows an answer-rule ticket only for its answers. Registering
-- and checking out check the same, under the event lock they already hold,
-- so a hidden ticket can't be had by sending its id. A waiting-list offer is
-- not checked again: the guest joined that list when the ticket showed.
--
-- register_self and begin_checkout are as 20261218110000_waitlist_offers and
-- 20261231090000_coupons, with one line after check_answers.

-- Released: the ticket it waits for is closed, past its own dates, or has
-- sold its own places (the page's releases() in registration-state.ts).
-- For its answers: the answer to the event's ticket question, as sent with
-- the registration, is one of its values (any_of), or none of them
-- (none_of). No answer shows no answer-rule ticket.
CREATE FUNCTION app.check_ticket_shown(tk public.ticket_types, p_answers jsonb)
  RETURNS void
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  wt public.ticket_types%ROWTYPE;
  given jsonb;
  picked text[];
  hit boolean;
BEGIN
  IF tk.show_after_ticket_id IS NOT NULL THEN
    SELECT * INTO wt FROM public.ticket_types t
     WHERE t.id = tk.show_after_ticket_id;
    IF FOUND AND NOT (
         wt.closed_at IS NOT NULL
         OR (wt.available_until IS NOT NULL AND now() >= wt.available_until)
         OR (wt.capacity IS NOT NULL AND wt.registered_count >= wt.capacity)
       ) THEN
      RAISE EXCEPTION 'registration: ticket not released' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF tk.show_if_field_id IS NOT NULL THEN
    SELECT a.value -> 'value' INTO given
      FROM jsonb_array_elements(coalesce(p_answers, '[]'::jsonb)) a
     WHERE a.value ->> 'field_id' = tk.show_if_field_id::text
     LIMIT 1;
    picked := CASE jsonb_typeof(given)
      WHEN 'string' THEN ARRAY[given #>> '{}']
      WHEN 'array' THEN ARRAY(SELECT jsonb_array_elements_text(given))
      ELSE '{}'::text[]
    END;
    picked := array_remove(picked, '');
    hit := picked && tk.show_if_values;
    IF cardinality(picked) = 0
       OR (tk.show_if_op = 'any_of' AND NOT hit)
       OR (tk.show_if_op = 'none_of' AND hit) THEN
      RAISE EXCEPTION 'registration: ticket not for answer' USING ERRCODE = 'P0001';
    END IF;
  END IF;
END
$$;
REVOKE ALL ON FUNCTION app.check_ticket_shown(public.ticket_types, jsonb)
  FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.register_self(p_event uuid, p_ticket uuid, p_name text, p_email text, p_answers jsonb, p_waitlist boolean, p_quantity integer, p_team jsonb, p_invite text DEFAULT NULL::text)
 RETURNS TABLE(registration_id uuid, ticket_code text, outcome text, send_pass boolean, attendee_name text, attendee_email text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  ev public.events%ROWTYPE;
  tk public.ticket_types%ROWTYPE;
  name_clean text := btrim(coalesce(p_name, ''));
  email_clean text := lower(btrim(coalesce(p_email, '')));
  held public.registrations%ROWTYPE;
  resend boolean;
  team jsonb;
  booking uuid;
  seat integer;
  seat_name text;
  seat_email text;
  new_id uuid;
  new_code text;
  owner uuid;
  invite uuid;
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

  -- An invitation lets them past "Invite only", for its own ticket.
  invite := app.check_invite(p_event, p_ticket, email_clean, p_invite);
  PERFORM app.registration_gate(ev, tk, invite IS NOT NULL);
  -- A paid ticket is bought at checkout; its waiting list is joined here,
  -- free, and paid for when a place is offered (app.begin_offer_checkout).
  IF tk.price_minor <> 0 AND NOT p_waitlist THEN
    RAISE EXCEPTION 'registration: paid' USING ERRCODE = 'P0001';
  END IF;
  -- A team waits together or not at all: no waiting list for teams.
  IF p_waitlist AND (NOT tk.waitlist_enabled OR tk.booking = 'team') THEN
    RAISE EXCEPTION 'registration: no waitlist' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO held FROM public.registrations r
   WHERE r.event_id = p_event AND r.attendee_email = email_clean
     AND r.status <> 'cancelled'
   ORDER BY r.created_at, r.booking_seat NULLS FIRST
   LIMIT 1;
  IF FOUND THEN
    -- A group's places are all this email's; a team's other places are
    -- its members', so only this email's own comes back.
    resend := held.status = 'confirmed' AND (
      held.ticket_sent_at IS NULL
      OR held.ticket_sent_at < now() - interval '1 minute');
    IF resend THEN
      UPDATE public.registrations r SET ticket_sent_at = now()
       WHERE r.id = held.id
          OR (held.booking_id IS NOT NULL AND held.team_name IS NULL
              AND r.booking_id = held.booking_id AND r.status = 'confirmed');
    END IF;
    RETURN QUERY
      SELECT r.id, r.ticket_code, 'exists'::text, resend, r.attendee_name,
             r.attendee_email
        FROM public.registrations r
       WHERE r.id = held.id
          OR (held.booking_id IS NOT NULL AND held.team_name IS NULL
              AND r.booking_id = held.booking_id AND r.status = 'confirmed')
       ORDER BY r.booking_seat NULLS FIRST;
    RETURN;
  END IF;

  PERFORM app.check_answers(p_event, p_answers);
  -- Tickets → Who sees it: released, and for these answers.
  PERFORM app.check_ticket_shown(tk, p_answers);
  team := app.clean_team(p_event, tk, email_clean, p_team,
    CASE WHEN p_waitlist THEN 1 ELSE p_quantity END);
  IF NOT p_waitlist THEN
    PERFORM app.check_booking_size(ev, tk, p_quantity);
  END IF;

  -- People waiting come first, and past "Waitlist on" everyone waits.
  IF NOT p_waitlist AND app.waiting_first(tk) THEN
    RAISE EXCEPTION 'registration: waitlist first' USING ERRCODE = 'P0001';
  END IF;

  SELECT u.id INTO owner FROM public.users u
   WHERE u.id = app.current_user_id() AND u.email = email_clean;

  IF p_quantity > 1 OR team IS NOT NULL THEN
    booking := gen_random_uuid();
  END IF;
  FOR seat IN 1..p_quantity LOOP
    IF seat = 1 OR team IS NULL THEN
      seat_name := name_clean;
      seat_email := email_clean;
    ELSE
      seat_name := team -> 'members' -> (seat - 2) ->> 'name';
      seat_email := team -> 'members' -> (seat - 2) ->> 'email';
    END IF;
    INSERT INTO public.registrations
      (event_id, ticket_type_id, user_id, attendee_name, attendee_email,
       status, source, ticket_sent_at, booking_id, booking_seat, team_name,
       invite_id)
    VALUES
      (p_event, p_ticket, CASE WHEN seat = 1 OR team IS NULL THEN owner END,
       seat_name, seat_email,
       CASE WHEN p_waitlist THEN 'waitlisted' ELSE 'confirmed' END, 'self',
       CASE WHEN p_waitlist THEN NULL ELSE now() END,
       booking, CASE WHEN booking IS NULL THEN NULL ELSE seat END,
       team ->> 'name', invite)
    RETURNING id, registrations.ticket_code INTO new_id, new_code;

    -- The answers are the buyer's or the leader's: on the first place only.
    IF seat = 1 THEN
      INSERT INTO public.registration_answers
        (registration_id, event_id, field_id, value, other_text)
      SELECT new_id, p_event, a.field_id, a.value, a.other_text
        FROM jsonb_to_recordset(p_answers) AS a(field_id uuid, value jsonb, other_text text);
    END IF;

    RETURN QUERY SELECT new_id, new_code,
      CASE WHEN p_waitlist THEN 'waitlisted' ELSE 'registered' END,
      NOT p_waitlist, seat_name, seat_email;
  END LOOP;
END
$function$;

CREATE OR REPLACE FUNCTION app.begin_checkout(p_event uuid, p_ticket uuid, p_name text, p_email text, p_answers jsonb, p_quantity integer, p_team jsonb, p_invite text DEFAULT NULL::text, p_coupon text DEFAULT NULL::text)
 RETURNS TABLE(order_id uuid, outcome text, total_minor bigint, currency text, purchaser_phone text, expires_at timestamp with time zone, payment_session_id text, registration_id uuid, ticket_code text, send_pass boolean, attendee_name text, attendee_email text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  ev public.events%ROWTYPE;
  tk public.ticket_types%ROWTYPE;
  name_clean text := btrim(coalesce(p_name, ''));
  email_clean text := lower(btrim(coalesce(p_email, '')));
  held public.registrations%ROWTYPE;
  resend boolean;
  pending public.orders%ROWTYPE;
  has_pending boolean;
  phone_field uuid;
  phone text;
  cp public.coupons%ROWTYPE;
  price bigint;
  fee record;
  share bigint;
  total bigint;
  owner uuid;
  invite uuid;
  team jsonb;
  new_order public.orders%ROWTYPE;
  booking uuid;
  seat integer;
  seat_name text;
  seat_email text;
  new_id uuid;
  first_id uuid;
BEGIN
  IF length(name_clean) NOT BETWEEN 1 AND 120
     OR length(email_clean) NOT BETWEEN 3 AND 254
     OR email_clean !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$'
     OR p_quantity IS NULL OR p_quantity NOT BETWEEN 1 AND 50
     OR length(coalesce(p_coupon, '')) > 60 THEN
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

  -- An invitation lets them past "Invite only", for its own ticket.
  invite := app.check_invite(p_event, p_ticket, email_clean, p_invite);
  PERFORM app.registration_gate(ev, tk, invite IS NOT NULL);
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
          OR (held.booking_id IS NOT NULL AND held.team_name IS NULL
              AND r.booking_id = held.booking_id AND r.status = 'confirmed');
    END IF;
    RETURN QUERY
      SELECT NULL::uuid, 'exists'::text, NULL::bigint, NULL::text,
        NULL::text, NULL::timestamptz, NULL::text, r.id, r.ticket_code, resend,
        r.attendee_name, r.attendee_email
        FROM public.registrations r
       WHERE r.id = held.id
          OR (held.booking_id IS NOT NULL AND held.team_name IS NULL
              AND r.booking_id = held.booking_id AND r.status = 'confirmed')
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
  -- Tickets → Who sees it: released, and for these answers.
  PERFORM app.check_ticket_shown(tk, p_answers);
  team := app.clean_team(p_event, tk, email_clean, p_team, p_quantity);
  IF team IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.blocked_contacts b
      JOIN jsonb_array_elements(team -> 'members') m
        ON b.value = m.value ->> 'email'
     WHERE b.event_id = p_event AND b.kind = 'email'
  ) THEN
    RAISE EXCEPTION 'blocked contact' USING ERRCODE = 'P0001';
  END IF;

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
  has_pending := FOUND;
  IF has_pending AND (pending.purchaser_phone <> phone
                      OR pending.purchaser_name <> name_clean) THEN
    RAISE EXCEPTION 'registration: in progress' USING ERRCODE = 'P0001';
  END IF;

  -- The code, if one was given; its own live order doesn't count against it.
  price := tk.price_minor;
  IF btrim(coalesce(p_coupon, '')) <> '' THEN
    cp := app.check_coupon(p_event, p_ticket, p_coupon, p_quantity,
      CASE WHEN has_pending THEN pending.id END);
    price := app.coupon_price(tk.price_minor, cp.kind, cp.value);
  END IF;

  -- Each ticket's fee, as if booked one by one.
  SELECT * INTO fee FROM app.paid_fee(price);

  IF has_pending THEN
    -- Resumed only at today's amounts: if the price, the code, who pays
    -- the fee or the fee itself changed since, it's let go and made again,
    -- so the guest is never asked for a total other than the one shown.
    IF pending.quantity = p_quantity AND pending.ticket_type_id = p_ticket
       AND pending.team IS NOT DISTINCT FROM team
       AND pending.currency = ev.currency
       AND pending.coupon_id IS NOT DISTINCT FROM cp.id
       AND coalesce(pending.list_price_minor, pending.price_minor) = tk.price_minor
       AND pending.price_minor = price
       AND pending.fee_paid_by = tk.fee_paid_by
       AND pending.gateway_fee_minor = fee.gateway * p_quantity
       AND pending.platform_fee_minor = fee.platform * p_quantity THEN
      RETURN QUERY SELECT pending.id, 'resumed'::text, pending.total_minor,
        pending.currency, pending.purchaser_phone, pending.expires_at,
        pending.payment_session_id, NULL::uuid, NULL::text, false,
        NULL::text, NULL::text;
      RETURN;
    END IF;
    UPDATE public.orders SET status = 'expired' WHERE id = pending.id;
  END IF;

  PERFORM app.check_booking_size(ev, tk, p_quantity);
  IF tk.fee_paid_by = 'guest' THEN
    share := price * p_quantity;
    total := share + (fee.gateway + fee.platform) * p_quantity;
  ELSE
    total := price * p_quantity;
    share := total - (fee.gateway + fee.platform) * p_quantity;
  END IF;

  -- People waiting come first, and past "Waitlist on" everyone waits.
  IF app.waiting_first(tk) THEN
    RAISE EXCEPTION 'registration: waitlist first' USING ERRCODE = 'P0001';
  END IF;

  SELECT u.id INTO owner FROM public.users u
   WHERE u.id = app.current_user_id() AND u.email = email_clean;

  IF price > 0 THEN
    INSERT INTO public.orders
      (event_id, ticket_type_id, user_id, purchaser_name, purchaser_email,
       purchaser_phone, answers, currency, fee_paid_by, price_minor, quantity,
       gateway_fee_minor, platform_fee_minor, total_minor,
       organizer_share_minor, expires_at, team, invite_id,
       coupon_id, coupon_code, list_price_minor)
    VALUES
      (p_event, p_ticket, owner, name_clean, email_clean, phone, p_answers,
       ev.currency, tk.fee_paid_by, price, p_quantity,
       fee.gateway * p_quantity, fee.platform * p_quantity,
       total, share, now() + interval '20 minutes', team, invite,
       cp.id, cp.code, CASE WHEN cp.id IS NOT NULL THEN tk.price_minor END)
    RETURNING * INTO new_order;

    RETURN QUERY SELECT new_order.id, 'created'::text, new_order.total_minor,
      new_order.currency, new_order.purchaser_phone, new_order.expires_at,
      NULL::text, NULL::uuid, NULL::text, false, NULL::text, NULL::text;
    RETURN;
  END IF;

  -- The code took the whole price: the places are confirmed now, with no
  -- payment. The order is kept, at ₹0, for the code's count and the
  -- organizer's records; it starts as paid_no_place so its own hold doesn't
  -- count against the places, as settling does.
  INSERT INTO public.orders
    (event_id, ticket_type_id, user_id, purchaser_name, purchaser_email,
     purchaser_phone, answers, currency, fee_paid_by, price_minor, quantity,
     gateway_fee_minor, platform_fee_minor, total_minor,
     organizer_share_minor, expires_at, team, invite_id,
     coupon_id, coupon_code, list_price_minor, status, paid_at)
  VALUES
    (p_event, p_ticket, owner, name_clean, email_clean, phone, p_answers,
     ev.currency, tk.fee_paid_by, 0, p_quantity, 0, 0, 0, 0, now(), team,
     invite, cp.id, cp.code, tk.price_minor, 'paid_no_place', now())
  RETURNING * INTO new_order;

  IF p_quantity > 1 OR team IS NOT NULL THEN
    booking := new_order.id;
  END IF;
  FOR seat IN 1..p_quantity LOOP
    IF seat = 1 OR team IS NULL THEN
      seat_name := name_clean;
      seat_email := email_clean;
    ELSE
      seat_name := team -> 'members' -> (seat - 2) ->> 'name';
      seat_email := team -> 'members' -> (seat - 2) ->> 'email';
    END IF;
    INSERT INTO public.registrations
      (event_id, ticket_type_id, user_id, attendee_name, attendee_email,
       status, source, ticket_sent_at, booking_id, booking_seat, team_name)
    VALUES
      (p_event, p_ticket, CASE WHEN seat = 1 OR team IS NULL THEN owner END,
       seat_name, seat_email, 'confirmed', 'paid', now(),
       booking, CASE WHEN booking IS NULL THEN NULL ELSE seat END,
       team ->> 'name')
    RETURNING id INTO new_id;
    IF seat = 1 THEN
      first_id := new_id;
      INSERT INTO public.registration_answers
        (registration_id, event_id, field_id, value, other_text)
      SELECT new_id, p_event, a.field_id, a.value, a.other_text
        FROM jsonb_to_recordset(p_answers)
          AS a(field_id uuid, value jsonb, other_text text);
    END IF;
  END LOOP;

  UPDATE public.orders o SET status = 'paid', registration_id = first_id
   WHERE o.id = new_order.id;

  INSERT INTO public.audit_log (event_id, action, target_id, details)
  VALUES (p_event, 'order.free', new_order.id::text,
    jsonb_build_object('coupon', cp.code, 'quantity', p_quantity,
      'list_price_minor', tk.price_minor, 'registration', first_id));

  RETURN QUERY SELECT new_order.id, 'free'::text, 0::bigint, ev.currency,
      phone, NULL::timestamptz, NULL::text, r.id, r.ticket_code, true,
      r.attendee_name, r.attendee_email
    FROM public.registrations r
   WHERE r.id = first_id OR (booking IS NOT NULL AND r.booking_id = booking)
   ORDER BY r.booking_seat NULLS FIRST;
END
$function$;
