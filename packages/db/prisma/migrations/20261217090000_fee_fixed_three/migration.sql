-- The platform fee's fixed part, ₹5 → ₹3 a paid ticket: 3% + ₹3 in all,
-- the same sums as feeFor() in packages/core. Orders already placed keep
-- the fees recorded on them; only checkouts from now on use this.
CREATE OR REPLACE FUNCTION app.paid_fee(price bigint)
  RETURNS TABLE (gateway bigint, platform bigint)
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog
  AS $$
    SELECT CASE WHEN price = 0 THEN 0::bigint ELSE (price * 236 + 9999) / 10000 END,
           CASE WHEN price = 0 THEN 0::bigint ELSE (price * 64 + 9999) / 10000 + 300 END
  $$;

-- A live order is resumed only at the amounts checkout would ask now: its
-- price, who pays the fee and the fee itself all unchanged. One from before
-- a change (this one, or the organizer editing the price) is let go and a
-- new one made, so the guest never pays a total other than the one shown.
CREATE OR REPLACE FUNCTION app.begin_checkout(
  p_event uuid,
  p_ticket uuid,
  p_name text,
  p_email text,
  p_answers jsonb,
  p_quantity integer,
  p_team jsonb
)
  RETURNS TABLE (order_id uuid, outcome text, total_minor bigint,
    currency text, purchaser_phone text, expires_at timestamptz,
    payment_session_id text, registration_id uuid, ticket_code text,
    send_pass boolean, attendee_name text, attendee_email text)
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
  team jsonb;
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

  -- Each ticket's fee, as if booked one by one.
  SELECT * INTO fee FROM app.paid_fee(tk.price_minor);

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
    -- Resumed only at today's amounts: if the price, who pays the fee or
    -- the fee itself changed since, it's let go and made again, so the
    -- guest is never asked for a total other than the one shown.
    IF pending.quantity = p_quantity AND pending.ticket_type_id = p_ticket
       AND pending.team IS NOT DISTINCT FROM team
       AND pending.currency = ev.currency
       AND pending.price_minor = tk.price_minor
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
     organizer_share_minor, expires_at, team)
  VALUES
    (p_event, p_ticket, owner, name_clean, email_clean, phone, p_answers,
     ev.currency, tk.fee_paid_by, tk.price_minor, p_quantity,
     fee.gateway * p_quantity, fee.platform * p_quantity,
     total, share, now() + interval '20 minutes', team)
  RETURNING * INTO new_order;

  RETURN QUERY SELECT new_order.id, 'created'::text, new_order.total_minor,
    new_order.currency, new_order.purchaser_phone, new_order.expires_at,
    NULL::text, NULL::uuid, NULL::text, false, NULL::text, NULL::text;
END
$$;
