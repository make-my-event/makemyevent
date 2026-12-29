-- A cap on unpaid holds per network (security audit 2026-12-29). A paid
-- checkout holds its places for 20 minutes before any payment, for any
-- email, so one visitor with throwaway addresses could keep a whole ticket
-- "being paid for" and turn real buyers away.
--
-- The app now tells the database which network a checkout came from, as a
-- keyed hash (lib/hold-network.ts) in the setting app.hold_network, and a
-- network may hold at most 20 unpaid places of an event at once. Paid and
-- expired orders don't count; nor do waitlist offers. begin_checkout is
-- otherwise unchanged from 20270102090000_registration_approval.

ALTER TABLE public.orders ADD COLUMN hold_network text;

COMMENT ON COLUMN public.orders.hold_network IS
  'A keyed hash of the network an unpaid checkout came from (never the
   address), for the cap on places one network may hold at once.';

-- What the cap counts: an event's live holds, by network.
CREATE INDEX orders_live_holds_by_network ON public.orders (event_id, hold_network)
  WHERE status = 'pending' AND hold_network IS NOT NULL;

CREATE OR REPLACE FUNCTION app.begin_checkout(p_event uuid, p_ticket uuid, p_name text, p_email text, p_answers jsonb, p_quantity integer, p_team jsonb, p_invite text DEFAULT NULL::text, p_coupon text DEFAULT NULL::text)
 RETURNS TABLE(order_id uuid, outcome text, total_minor bigint, currency text, purchaser_phone text, expires_at timestamp with time zone, payment_session_id text, registration_id uuid, ticket_code text, send_pass boolean, attendee_name text, attendee_email text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  -- The network this came from, as the app's keyed hash (app.hold_network,
  -- set for this transaction); never the address itself.
  network text := CASE WHEN current_setting('app.hold_network', true) ~ '^[0-9a-f]{32}$'
                       THEN current_setting('app.hold_network', true) END;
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
  -- Applied for through app.register_self, and paid for once accepted.
  IF tk.needs_approval THEN
    RAISE EXCEPTION 'registration: needs approval' USING ERRCODE = 'P0001';
  END IF;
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
    -- One network holds at most 20 unpaid places of the event at once, so
    -- nobody can keep a ticket "being paid for" with throwaway emails. The
    -- event row is locked above, so two holds can't both slip under it.
    IF network IS NOT NULL AND p_quantity + (
         SELECT coalesce(sum(o.quantity), 0) FROM public.orders o
          WHERE o.event_id = p_event AND o.status = 'pending'
            AND o.expires_at > now() AND o.offer_registration_id IS NULL
            AND o.hold_network = network) > 20 THEN
      RAISE EXCEPTION 'checkout: network holds' USING ERRCODE = 'P0001';
    END IF;
    INSERT INTO public.orders
      (event_id, ticket_type_id, user_id, purchaser_name, purchaser_email,
       purchaser_phone, answers, currency, fee_paid_by, price_minor, quantity,
       gateway_fee_minor, platform_fee_minor, total_minor,
       organizer_share_minor, expires_at, team, invite_id,
       coupon_id, coupon_code, list_price_minor, hold_network)
    VALUES
      (p_event, p_ticket, owner, name_clean, email_clean, phone, p_answers,
       ev.currency, tk.fee_paid_by, price, p_quantity,
       fee.gateway * p_quantity, fee.platform * p_quantity,
       total, share, now() + interval '20 minutes', team, invite,
       cp.id, cp.code, CASE WHEN cp.id IS NOT NULL THEN tk.price_minor END,
       network)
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
