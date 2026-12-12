-- ---------------------------------------------------------------------------
-- Invite-only tickets: share links, email invitations and access codes
--
-- An invite-only ticket is left off the event page. People reach it three
-- ways, each a row of ticket_invites for that one ticket:
--
--   link   a share link, /event/{slug}?invite={token}, for anyone who has
--          it; a label ("Speakers"), an optional most uses and end date
--   email  one person's own link, emailed to them; only their email can
--          use it, once
--   code   an access code typed on the event page (Luma's unlock codes);
--          an optional most uses and end date
--
-- A link's token is never stored: only its SHA-256 (token_hash). The server
-- makes the token from the invite's id with its signing key, so the team
-- can copy the link again later, and a copy of this table can't be used to
-- get in. A code is short and typed, so it is stored as it is, as before.
--
-- Turning an invite off (revoked_at) or its end date passing stops it at
-- once. A use is a booking made with it that still holds (confirmed or
-- waitlisted), or a payment for one under way: app.invite_uses() counts
-- them, so a cancelled place or an unpaid checkout gives its use back.
--
-- app.check_invite() decides, under the event's lock that registering and
-- checkout already take, so two people can't both take an invite's last
-- use. The booking keeps which invite let it in (registrations.invite_id,
-- orders.invite_id, copied to the places when the payment settles).
-- ---------------------------------------------------------------------------

ALTER TABLE "ticket_invites"
  ADD COLUMN "token_hash" bytea,
  ADD COLUMN "label" text;

-- Email invites from before had no link: they get one that no one holds.
UPDATE "ticket_invites"
   SET token_hash = sha256(convert_to(gen_random_uuid()::text, 'UTF8'))
 WHERE kind = 'email' AND token_hash IS NULL;

ALTER TABLE "ticket_invites"
  DROP CONSTRAINT "ticket_invites_shape",
  ADD CONSTRAINT "ticket_invites_shape" CHECK (
    CASE kind
      WHEN 'link' THEN token_hash IS NOT NULL AND email IS NULL AND code IS NULL
      WHEN 'email' THEN token_hash IS NOT NULL AND email IS NOT NULL
        AND code IS NULL AND max_uses IS NULL
      WHEN 'code' THEN code IS NOT NULL AND email IS NULL AND token_hash IS NULL
      ELSE false
    END),
  ADD CONSTRAINT "ticket_invites_token_hash" CHECK (octet_length(token_hash) = 32),
  ADD CONSTRAINT "ticket_invites_label" CHECK (length(label) BETWEEN 1 AND 60);

CREATE UNIQUE INDEX "ticket_invites_token_hash_key" ON "ticket_invites"("token_hash");
CREATE INDEX "ticket_invites_ticket_type_id_idx" ON "ticket_invites"("ticket_type_id");

GRANT INSERT (id, token_hash, label), UPDATE (label) ON "ticket_invites" TO app_user;

ALTER TABLE "registrations"
  ADD COLUMN "invite_id" uuid
    REFERENCES "ticket_invites"("id") ON DELETE SET NULL;
CREATE INDEX "registrations_invite_id_idx" ON "registrations"("invite_id");

ALTER TABLE "orders"
  ADD COLUMN "invite_id" uuid
    REFERENCES "ticket_invites"("id") ON DELETE SET NULL;
CREATE INDEX "orders_invite_id_idx" ON "orders"("invite_id");

-- How many bookings an invite is holding now.
CREATE FUNCTION app.invite_uses(p_invite uuid) RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT (SELECT count(DISTINCT coalesce(r.booking_id, r.id))
              FROM public.registrations r
             WHERE r.invite_id = p_invite AND r.status <> 'cancelled')
         + (SELECT count(*) FROM public.orders o
             WHERE o.invite_id = p_invite AND o.status = 'pending'
               AND o.expires_at > now())
  $$;

-- The invite a token or code names, at this event, if it is on and hasn't
-- ended. Its uses are the caller's to count.
CREATE FUNCTION app.find_invite(p_event uuid, p_secret text)
  RETURNS public.ticket_invites
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  inv public.ticket_invites%ROWTYPE;
  secret text := btrim(coalesce(p_secret, ''));
BEGIN
  IF length(secret) NOT BETWEEN 4 AND 200 THEN
    RETURN NULL;
  END IF;
  SELECT * INTO inv FROM public.ticket_invites i
   WHERE i.event_id = p_event
     AND ((i.kind IN ('link', 'email')
           AND i.token_hash = sha256(convert_to(secret, 'UTF8')))
       OR (i.kind = 'code' AND i.code = upper(secret)));
  IF NOT FOUND OR inv.revoked_at IS NOT NULL
     OR (inv.expires_at IS NOT NULL AND inv.expires_at <= now()) THEN
    RETURN NULL;
  END IF;
  RETURN inv;
END
$$;

-- The most bookings an invite may hold.
CREATE FUNCTION app.invite_limit(inv public.ticket_invites) RETURNS bigint
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog
  AS $$
    SELECT CASE WHEN inv.kind = 'email' THEN 1
                ELSE coalesce(inv.max_uses, 2147483647) END
  $$;

-- For the event page: which ticket a link or code opens, before anyone
-- registers. Only an invite that can still be used; its email, for an
-- email invitation, so the form can start with it.
CREATE FUNCTION app.invite_preview(p_event uuid, p_secret text)
  RETURNS TABLE (ticket_id uuid, kind text, email text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  inv public.ticket_invites;
BEGIN
  inv := app.find_invite(p_event, p_secret);
  IF inv.id IS NULL OR app.invite_uses(inv.id) >= app.invite_limit(inv) THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT inv.ticket_type_id, inv.kind, inv.email;
END
$$;

-- Registering or checking out with a link or code: the invite to record,
-- or null with none given. Refuses one that isn't for this ticket, is off,
-- has ended or is used up, or is another person's email invitation.
-- Someone already holding a place at the event is let through, to be told
-- so (and sent their pass again) as anyone is.
CREATE FUNCTION app.check_invite(p_event uuid, p_ticket uuid, p_email text,
  p_secret text)
  RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  inv public.ticket_invites;
BEGIN
  IF p_secret IS NULL OR btrim(p_secret) = '' THEN
    RETURN NULL;
  END IF;
  inv := app.find_invite(p_event, p_secret);
  IF inv.id IS NULL OR inv.ticket_type_id <> p_ticket THEN
    RAISE EXCEPTION 'registration: invite invalid' USING ERRCODE = 'P0001';
  END IF;
  PERFORM 1 FROM public.ticket_invites i WHERE i.id = inv.id FOR UPDATE;
  IF inv.kind = 'email' AND inv.email <> p_email THEN
    RAISE EXCEPTION 'registration: invite email' USING ERRCODE = 'P0001';
  END IF;
  IF app.invite_uses(inv.id) >= app.invite_limit(inv) AND NOT EXISTS (
       SELECT 1 FROM public.registrations r
        WHERE r.event_id = p_event AND r.attendee_email = p_email
          AND r.status <> 'cancelled') THEN
    RAISE EXCEPTION 'registration: invite used' USING ERRCODE = 'P0001';
  END IF;
  RETURN inv.id;
END
$$;

REVOKE ALL ON FUNCTION app.invite_uses(uuid), app.find_invite(uuid, text),
  app.invite_limit(public.ticket_invites),
  app.check_invite(uuid, uuid, text, text),
  app.invite_preview(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.invite_preview(uuid, text) TO app_user;

-- A paid booking made with an invite: its places keep which one, once the
-- payment settles them.
CREATE FUNCTION app.order_invite_to_places() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  UPDATE public.registrations r SET invite_id = NEW.invite_id
   WHERE r.event_id = NEW.event_id
     AND (r.id = NEW.registration_id OR r.booking_id = NEW.id)
     AND r.invite_id IS NULL;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION app.order_invite_to_places() FROM PUBLIC;

CREATE TRIGGER orders_invite_to_places
  AFTER UPDATE OF status ON "orders"
  FOR EACH ROW
  WHEN (NEW.status = 'paid' AND OLD.status IS DISTINCT FROM 'paid'
        AND NEW.invite_id IS NOT NULL)
  EXECUTE FUNCTION app.order_invite_to_places();

-- The gate, with the way past "Invite only" that an invitation gives.
DROP FUNCTION app.registration_gate(public.events, public.ticket_types);
CREATE FUNCTION app.registration_gate(ev public.events, tk public.ticket_types,
  invited boolean DEFAULT false)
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
  IF ev.status = 'completed' THEN
    RAISE EXCEPTION 'registration: closed' USING ERRCODE = 'P0001';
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
  IF tk.available_from IS NOT NULL AND now() < tk.available_from THEN
    RAISE EXCEPTION 'registration: ticket not yet' USING ERRCODE = 'P0001';
  END IF;
  IF tk.available_until IS NOT NULL AND now() >= tk.available_until THEN
    RAISE EXCEPTION 'registration: ticket ended' USING ERRCODE = 'P0001';
  END IF;
  IF tk.invite_only AND NOT coalesce(invited, false) THEN
    RAISE EXCEPTION 'registration: invite only' USING ERRCODE = 'P0001';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION app.registration_gate(public.events, public.ticket_types,
  boolean) FROM PUBLIC;

-- Registering and checking out take the invite, as above; otherwise as
-- 20261207090000_advanced_settings and 20261217090000_fee_fixed_three.
DROP FUNCTION app.register_self(uuid, uuid, text, text, jsonb, boolean,
  integer, jsonb);

CREATE FUNCTION app.register_self(
  p_event uuid,
  p_ticket uuid,
  p_name text,
  p_email text,
  p_answers jsonb,
  p_waitlist boolean,
  p_quantity integer,
  p_team jsonb,
  p_invite text DEFAULT NULL
)
  RETURNS TABLE (registration_id uuid, ticket_code text, outcome text,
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
  IF tk.price_minor <> 0 THEN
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
  team := app.clean_team(p_event, tk, email_clean, p_team,
    CASE WHEN p_waitlist THEN 1 ELSE p_quantity END);
  IF NOT p_waitlist THEN
    PERFORM app.check_booking_size(ev, tk, p_quantity);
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
$$;
REVOKE ALL ON FUNCTION app.register_self(uuid, uuid, text, text, jsonb, boolean,
  integer, jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.register_self(uuid, uuid, text, text, jsonb,
  boolean, integer, jsonb, text) TO app_user;

DROP FUNCTION app.begin_checkout(uuid, uuid, text, text, jsonb, integer, jsonb);

CREATE FUNCTION app.begin_checkout(
  p_event uuid,
  p_ticket uuid,
  p_name text,
  p_email text,
  p_answers jsonb,
  p_quantity integer,
  p_team jsonb,
  p_invite text DEFAULT NULL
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
  invite uuid;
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
     organizer_share_minor, expires_at, team, invite_id)
  VALUES
    (p_event, p_ticket, owner, name_clean, email_clean, phone, p_answers,
     ev.currency, tk.fee_paid_by, tk.price_minor, p_quantity,
     fee.gateway * p_quantity, fee.platform * p_quantity,
     total, share, now() + interval '20 minutes', team, invite)
  RETURNING * INTO new_order;

  RETURN QUERY SELECT new_order.id, 'created'::text, new_order.total_minor,
    new_order.currency, new_order.purchaser_phone, new_order.expires_at,
    NULL::text, NULL::uuid, NULL::text, false, NULL::text, NULL::text;
END
$$;
REVOKE ALL ON FUNCTION app.begin_checkout(uuid, uuid, text, text, jsonb, integer,
  jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.begin_checkout(uuid, uuid, text, text, jsonb,
  integer, jsonb, text) TO app_user;
