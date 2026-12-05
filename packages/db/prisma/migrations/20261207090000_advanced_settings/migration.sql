-- ---------------------------------------------------------------------------
-- Advanced settings (Event Page), team tickets and check-out
--
-- events
--   tickets_first      the registration card asks for the ticket before the
--                      questions (when there is more than one to choose)
--   thank_you_*        the host's own words after registering, on the done
--                      screen and in the pass email (Eventbrite's "order
--                      confirmation" message), with an optional button
--   checkin_email      the guest is emailed when they are checked in, once
--                      per day of the event (Tickera's check-in notice)
--   checkout_enabled   the door can scan people out and back in; "inside
--                      now" counts those checked in and not out
--
-- ticket_types.booking: one place, a group (one buyer, several passes in
-- their name, as 20261206090000_group_booking) or a team (a leader and
-- named members, each their own pass and email, between team_min and
-- team_max people with the leader; Devfolio's and Unstop's team sizes). A
-- group with no max_per_person books up to the places left, at most 50.
--
-- registrations.team_name, on every place of a team. orders.team keeps a
-- paid team's name and members until the payment settles.
--
-- check_ins.out_at: when the guest last left, null while inside. Scanning
-- them in again clears it (re-entry). The door's own check-in stays the
-- record of their first entry that day.
-- ---------------------------------------------------------------------------

ALTER TABLE "events"
  ADD COLUMN "tickets_first" boolean NOT NULL DEFAULT false,
  ADD COLUMN "thank_you_message" text,
  ADD COLUMN "thank_you_link_label" text,
  ADD COLUMN "thank_you_link_url" text,
  ADD COLUMN "checkin_email" boolean NOT NULL DEFAULT false,
  ADD COLUMN "checkout_enabled" boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT "events_thank_you" CHECK (
    (thank_you_message IS NULL OR length(thank_you_message) BETWEEN 1 AND 600)
    AND (thank_you_link_label IS NULL) = (thank_you_link_url IS NULL)
    AND (thank_you_link_label IS NULL OR length(thank_you_link_label) BETWEEN 1 AND 40)
    AND (thank_you_link_url IS NULL OR (
      length(thank_you_link_url) <= 2000 AND thank_you_link_url ~ '^https://')));

GRANT INSERT (tickets_first, thank_you_message, thank_you_link_label,
  thank_you_link_url, checkin_email, checkout_enabled),
  UPDATE (tickets_first, thank_you_message, thank_you_link_label,
  thank_you_link_url, checkin_email, checkout_enabled)
  ON "events" TO app_user;

ALTER TABLE "ticket_types"
  ADD COLUMN "booking" text NOT NULL DEFAULT 'one',
  ADD COLUMN "team_min" smallint,
  ADD COLUMN "team_max" smallint;

UPDATE "ticket_types" SET booking = 'group' WHERE max_per_person IS NOT NULL;

ALTER TABLE "ticket_types"
  ADD CONSTRAINT "ticket_types_booking" CHECK (
    CASE booking
      WHEN 'one' THEN max_per_person IS NULL
        AND team_min IS NULL AND team_max IS NULL
      WHEN 'group' THEN (max_per_person IS NULL OR max_per_person BETWEEN 2 AND 50)
        AND team_min IS NULL AND team_max IS NULL
      WHEN 'team' THEN max_per_person IS NULL
        AND team_min BETWEEN 1 AND 50 AND team_max BETWEEN 2 AND 50
        AND team_min <= team_max
      ELSE false
    END);

GRANT INSERT (booking, team_min, team_max), UPDATE (booking, team_min, team_max)
  ON "ticket_types" TO app_user;

DROP TRIGGER ticket_types_touch_updated_at ON "ticket_types";
CREATE TRIGGER ticket_types_touch_updated_at
  BEFORE UPDATE OF name, price_minor, capacity, max_per_person,
    waitlist_enabled, invite_only, closed_at, position, booking, team_min,
    team_max
  ON "ticket_types"
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

ALTER TABLE "registrations"
  ADD COLUMN "team_name" text,
  ADD CONSTRAINT "registrations_team_name" CHECK (
    team_name IS NULL OR (length(team_name) BETWEEN 1 AND 60 AND booking_id IS NOT NULL));

-- Guests filtered by team.
CREATE INDEX "registrations_event_id_team_name_idx" ON "registrations" ("event_id", "team_name");

ALTER TABLE "orders"
  ADD COLUMN "team" jsonb,
  ADD CONSTRAINT "orders_team" CHECK (team IS NULL OR jsonb_typeof(team) = 'object');

ALTER TABLE "check_ins"
  ADD COLUMN "out_at" timestamptz,
  ADD COLUMN "out_by" uuid,
  ADD CONSTRAINT "check_ins_out_by_fkey" FOREIGN KEY ("out_by")
    REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

CREATE INDEX "check_ins_out_by_idx" ON "check_ins" ("out_by");

-- Scanning out and back in: the team updates out_at only; when and by whom
-- come from the database, and only while the event has check-out on.
GRANT UPDATE (out_at) ON "check_ins" TO app_user;
CREATE POLICY check_ins_update ON "check_ins"
  FOR UPDATE TO app_user
  USING (event_id = ANY ((SELECT app.team_events())::uuid[]))
  WITH CHECK (event_id = ANY ((SELECT app.team_events())::uuid[]));

CREATE FUNCTION app.stamp_check_out() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF NEW.out_at IS NOT NULL THEN
    IF NOT coalesce((SELECT e.checkout_enabled FROM public.events e
                      WHERE e.id = NEW.event_id), false) THEN
      RAISE EXCEPTION 'check-out off' USING ERRCODE = 'P0001';
    END IF;
    IF OLD.out_at IS NULL THEN
      NEW.out_at := now();
      NEW.out_by := app.current_user_id();
    ELSE
      NEW.out_at := OLD.out_at;
    END IF;
  ELSE
    NEW.out_by := NULL;
  END IF;
  RETURN NEW;
END
$$;

REVOKE ALL ON FUNCTION app.stamp_check_out() FROM PUBLIC;

CREATE TRIGGER check_ins_stamp_out
  BEFORE UPDATE OF out_at ON "check_ins"
  FOR EACH ROW EXECUTE FUNCTION app.stamp_check_out();

-- ---------------------------------------------------------------------------
-- How many places one booking may take, by the ticket's kind
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.check_booking_size(ev public.events,
  tk public.ticket_types, p_quantity integer)
  RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  holds record;
  ticket_left bigint;
  event_left bigint;
  most bigint;
  -- PL/pgSQL reads an IF's condition up to the first THEN, so the limit by
  -- kind is worked out first.
  per_booking integer := CASE tk.booking
                           WHEN 'group' THEN coalesce(tk.max_per_person, 50)
                           WHEN 'team' THEN tk.team_max
                           ELSE 1 END;
BEGIN
  IF p_quantity IS NULL OR p_quantity < 1 THEN
    RAISE EXCEPTION 'registration: bad input' USING ERRCODE = 'P0001';
  END IF;
  IF p_quantity > per_booking THEN
    RAISE EXCEPTION 'registration: too many' USING ERRCODE = 'P0001';
  END IF;
  IF tk.booking = 'team' AND p_quantity < tk.team_min THEN
    RAISE EXCEPTION 'registration: team size' USING ERRCODE = 'P0001';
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

-- A team as sent ({"name": ..., "members": [{"name", "email"}, ...]}, the
-- leader not among the members), checked and tidied: a name; each member
-- named, with a valid email, no email twice (the leader's included), and
-- none already holding a place at the event. Null for a ticket that is
-- not for teams, which must not be sent one.
CREATE FUNCTION app.clean_team(p_event uuid, tk public.ticket_types,
  p_leader_email text, p_team jsonb, p_quantity integer)
  RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  team_name text;
  members jsonb := '[]'::jsonb;
  m jsonb;
  m_name text;
  m_email text;
  seen text[] := ARRAY[p_leader_email];
  taken text;
BEGIN
  IF tk.booking <> 'team' THEN
    IF p_team IS NOT NULL THEN
      RAISE EXCEPTION 'registration: bad input' USING ERRCODE = 'P0001';
    END IF;
    RETURN NULL;
  END IF;
  IF p_team IS NULL OR jsonb_typeof(p_team) <> 'object'
     OR jsonb_typeof(p_team -> 'members') IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_team -> 'members') <> p_quantity - 1 THEN
    RAISE EXCEPTION 'registration: team needed' USING ERRCODE = 'P0001';
  END IF;
  team_name := btrim(coalesce(p_team ->> 'name', ''));
  IF length(team_name) NOT BETWEEN 1 AND 60 THEN
    RAISE EXCEPTION 'registration: team name' USING ERRCODE = 'P0001';
  END IF;
  FOR m IN SELECT value FROM jsonb_array_elements(p_team -> 'members') LOOP
    m_name := btrim(coalesce(m ->> 'name', ''));
    m_email := lower(btrim(coalesce(m ->> 'email', '')));
    IF length(m_name) NOT BETWEEN 1 AND 120
       OR length(m_email) NOT BETWEEN 3 AND 254
       OR m_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' THEN
      RAISE EXCEPTION 'registration: member details' USING ERRCODE = 'P0001';
    END IF;
    IF m_email = ANY (seen) THEN
      RAISE EXCEPTION 'registration: member twice' USING ERRCODE = 'P0001';
    END IF;
    seen := seen || m_email;
    members := members || jsonb_build_object('name', m_name, 'email', m_email);
  END LOOP;
  SELECT r.attendee_email INTO taken FROM public.registrations r
   WHERE r.event_id = p_event AND r.status <> 'cancelled'
     AND r.attendee_email = ANY (seen[2:])
   LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'registration: member registered %', taken USING ERRCODE = 'P0001';
  END IF;
  RETURN jsonb_build_object('name', team_name, 'members', members);
END
$$;

REVOKE ALL ON FUNCTION app.clean_team(uuid, public.ticket_types, text, jsonb,
  integer) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- Free tickets: app.register_self, now with a team, and each place's own
-- name and email returned (a team member's pass goes to them)
-- ---------------------------------------------------------------------------

DROP FUNCTION app.register_self(uuid, uuid, text, text, jsonb, boolean, integer);

CREATE FUNCTION app.register_self(
  p_event uuid,
  p_ticket uuid,
  p_name text,
  p_email text,
  p_answers jsonb,
  p_waitlist boolean,
  p_quantity integer,
  p_team jsonb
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
       status, source, ticket_sent_at, booking_id, booking_seat, team_name)
    VALUES
      (p_event, p_ticket, CASE WHEN seat = 1 OR team IS NULL THEN owner END,
       seat_name, seat_email,
       CASE WHEN p_waitlist THEN 'waitlisted' ELSE 'confirmed' END, 'self',
       CASE WHEN p_waitlist THEN NULL ELSE now() END,
       booking, CASE WHEN booking IS NULL THEN NULL ELSE seat END,
       team ->> 'name')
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
  integer, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.register_self(uuid, uuid, text, text, jsonb,
  boolean, integer, jsonb) TO app_user;

-- ---------------------------------------------------------------------------
-- Paid tickets: app.begin_checkout, now with a team (priced per member:
-- the quantity is the team's size). A live order is resumed only for the
-- same ticket, size and team; otherwise it is let go and a new one made.
-- ---------------------------------------------------------------------------

DROP FUNCTION app.begin_checkout(uuid, uuid, text, text, jsonb, integer);

CREATE FUNCTION app.begin_checkout(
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
    IF pending.quantity = p_quantity AND pending.ticket_type_id = p_ticket
       AND pending.team IS NOT DISTINCT FROM team THEN
      RETURN QUERY SELECT pending.id, 'resumed'::text, pending.total_minor,
        pending.currency, pending.purchaser_phone, pending.expires_at,
        pending.payment_session_id, NULL::uuid, NULL::text, false,
        NULL::text, NULL::text;
      RETURN;
    END IF;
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

REVOKE ALL ON FUNCTION app.begin_checkout(uuid, uuid, text, text, jsonb, integer,
  jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.begin_checkout(uuid, uuid, text, text, jsonb,
  integer, jsonb) TO app_user;

-- ---------------------------------------------------------------------------
-- Settling: a team's places go to its members, each by their own name and
-- email; if any member took a place meanwhile, none are given and the
-- order is paid_no_place, to be refunded. Rows come back with each place's
-- own name and email.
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
  seat_name text;
  seat_email text;
  emails text[];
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
        o.event_id, r.attendee_name, r.attendee_email, tk_name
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

  IF o.quantity > 1 OR o.team IS NOT NULL THEN
    booking := o.id;
  END IF;
  emails := ARRAY[o.purchaser_email] || coalesce(ARRAY(
    SELECT m.value ->> 'email' FROM jsonb_array_elements(o.team -> 'members') m),
    ARRAY[]::text[]);

  IF ev_status = 'cancelled' THEN
    reason := 'event cancelled';
  ELSIF EXISTS (
    SELECT 1 FROM public.registrations r
     WHERE r.event_id = o.event_id AND r.attendee_email = ANY (emails)
       AND r.status <> 'cancelled'
  ) THEN
    reason := 'already registered';
  ELSE
    BEGIN
      FOR seat IN 1..o.quantity LOOP
        IF seat = 1 OR o.team IS NULL THEN
          seat_name := o.purchaser_name;
          seat_email := o.purchaser_email;
        ELSE
          seat_name := o.team -> 'members' -> (seat - 2) ->> 'name';
          seat_email := o.team -> 'members' -> (seat - 2) ->> 'email';
        END IF;
        INSERT INTO public.registrations
          (event_id, ticket_type_id, user_id, attendee_name, attendee_email,
           status, source, ticket_sent_at, booking_id, booking_seat, team_name)
        VALUES
          (o.event_id, o.ticket_type_id,
           CASE WHEN seat = 1 OR o.team IS NULL THEN o.user_id END,
           seat_name, seat_email, 'confirmed', 'paid', now(),
           booking, CASE WHEN booking IS NULL THEN NULL ELSE seat END,
           o.team ->> 'name')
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
      o.event_id, r.attendee_name, r.attendee_email, tk_name
    FROM public.registrations r
   WHERE r.id = first_id OR (booking IS NOT NULL AND r.booking_id = booking)
   ORDER BY r.booking_seat NULLS FIRST;
END
$$;

-- ---------------------------------------------------------------------------
-- Duplicate an event: the new settings and ticket kinds come across too
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.duplicate_event(source uuid, new_slug text, new_title text)
  RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  me uuid := app.current_user_id();
  ev public.events;
  copy_id uuid := gen_random_uuid();
  my_email text;
  old_prefix text := 'events/' || source::text || '/';
  new_prefix text := 'events/' || copy_id::text || '/';
  pair record;
  -- Old id to new, for fields, tickets, doors and members.
  ids jsonb := '{}'::jsonb;
BEGIN
  SELECT * INTO ev FROM public.events e WHERE e.id = source;
  IF NOT FOUND OR ev.removed_at IS NOT NULL OR me IS NULL
     OR ev.host_user_id IS DISTINCT FROM me THEN
    RAISE EXCEPTION 'duplicate: not yours' USING ERRCODE = 'P0001';
  END IF;
  SELECT lower(u.email) INTO my_email FROM public.users u WHERE u.id = me;
  IF EXISTS (SELECT 1 FROM public.event_members m
              WHERE m.event_id = source AND m.email IS DISTINCT FROM my_email)
     AND NOT app.has_two_step() THEN
    RAISE EXCEPTION 'duplicate: two-step' USING ERRCODE = 'P0001';
  END IF;

  -- The address may be taken (by another host's draft, or an old address
  -- kept for links): null, and the caller tries the next number.
  BEGIN
    INSERT INTO public.events (id, host_user_id, slug, title, about, format,
      venue_name, venue_address, venue_city, venue_lat, venue_lng, online_url,
      time_zone, capacity, currency, logo_path, poster_path, poster_alt,
      status, listed, tickets_first, thank_you_message, thank_you_link_label,
      thank_you_link_url, checkin_email, checkout_enabled)
    VALUES (copy_id, me, new_slug, new_title,
      CASE WHEN ev.about IS NULL THEN NULL
        ELSE replace(ev.about::text, old_prefix, new_prefix)::jsonb END,
      ev.format, ev.venue_name, ev.venue_address, ev.venue_city,
      ev.venue_lat, ev.venue_lng, ev.online_url, ev.time_zone, ev.capacity,
      ev.currency,
      -- Whatever folder the original's files are in, the copy's are in its own.
      regexp_replace(ev.logo_path, '^events/[^/]+/', new_prefix),
      regexp_replace(ev.poster_path, '^events/[^/]+/', new_prefix),
      ev.poster_alt, 'draft', ev.listed, ev.tickets_first,
      ev.thank_you_message, ev.thank_you_link_label, ev.thank_you_link_url,
      ev.checkin_email, ev.checkout_enabled);
  EXCEPTION WHEN unique_violation THEN
    RETURN NULL;
  END;

  INSERT INTO public.event_links (event_id, kind, url, position)
  SELECT copy_id, l.kind, l.url, l.position
    FROM public.event_links l WHERE l.event_id = source;

  -- Tickets, in their order, with fresh counts and open.
  FOR pair IN
    SELECT t.id AS old_id, gen_random_uuid() AS new_id
      FROM public.ticket_types t WHERE t.event_id = source
  LOOP
    ids := ids || jsonb_build_object(pair.old_id::text, pair.new_id::text);
    INSERT INTO public.ticket_types (id, event_id, name, price_minor, capacity,
      max_per_person, waitlist_enabled, invite_only, description, multi_day,
      transferable, position, fee_paid_by, booking, team_min, team_max)
    SELECT pair.new_id, copy_id, t.name, t.price_minor, t.capacity,
      t.max_per_person, t.waitlist_enabled, t.invite_only, t.description,
      t.multi_day, t.transferable, t.position, t.fee_paid_by, t.booking,
      t.team_min, t.team_max
      FROM public.ticket_types t WHERE t.id = pair.old_id;
  END LOOP;

  -- The form. The new event already has name and email (app.start_form);
  -- they take the original's wording and place. Everything else is the
  -- original's, archived questions left behind.
  DELETE FROM public.form_fields f WHERE f.event_id = copy_id AND f.core IS NULL;
  FOR pair IN
    SELECT f.id AS old_id, coalesce(n.id, gen_random_uuid()) AS new_id,
           n.id IS NOT NULL AS core
      FROM public.form_fields f
      LEFT JOIN public.form_fields n
        ON n.event_id = copy_id AND n.core = f.core
     WHERE f.event_id = source AND f.archived_at IS NULL
  LOOP
    ids := ids || jsonb_build_object(pair.old_id::text, pair.new_id::text);
    IF pair.core THEN
      UPDATE public.form_fields n
         SET label = f.label, placeholder = f.placeholder, help = f.help,
             position = f.position, settings = f.settings
        FROM public.form_fields f
       WHERE n.id = pair.new_id AND f.id = pair.old_id;
    ELSE
      INSERT INTO public.form_fields (id, event_id, kind, label, placeholder,
        help, required, position, settings, show_if)
      SELECT pair.new_id, copy_id, f.kind, f.label, f.placeholder, f.help,
        f.required, f.position, f.settings, f.show_if
        FROM public.form_fields f WHERE f.id = pair.old_id;
    END IF;
  END LOOP;

  -- Pass designs.
  INSERT INTO public.ticket_designs (ticket_type_id, event_id, base, accent, layers)
  SELECT (ids ->> d.ticket_type_id::text)::uuid, copy_id, d.base, d.accent, d.layers
    FROM public.ticket_designs d WHERE d.event_id = source;

  -- Open doors only; switched on once they exist, as the switch requires.
  FOR pair IN
    SELECT d.id AS old_id, gen_random_uuid() AS new_id
      FROM public.event_doors d
     WHERE d.event_id = source AND d.retired_at IS NULL
  LOOP
    ids := ids || jsonb_build_object(pair.old_id::text, pair.new_id::text);
    INSERT INTO public.event_doors (id, event_id, name, position)
    SELECT pair.new_id, copy_id, d.name, d.position
      FROM public.event_doors d WHERE d.id = pair.old_id;
  END LOOP;
  IF ev.doors_enabled THEN
    UPDATE public.events SET doors_enabled = true WHERE id = copy_id;
  END IF;

  -- The team, invited afresh. The caller owns the copy, so is not on it.
  FOR pair IN
    SELECT m.id AS old_id, gen_random_uuid() AS new_id
      FROM public.event_members m
     WHERE m.event_id = source AND m.email IS DISTINCT FROM my_email
  LOOP
    ids := ids || jsonb_build_object(pair.old_id::text, pair.new_id::text);
    INSERT INTO public.event_members (id, event_id, email, display_name, role,
      invited_by_id)
    SELECT pair.new_id, copy_id, m.email, m.display_name, m.role, me
      FROM public.event_members m WHERE m.id = pair.old_id;
  END LOOP;
  IF ev.doors_enabled THEN
    INSERT INTO public.door_assignments (member_id, event_id, door_id)
    SELECT (ids ->> a.member_id::text)::uuid, copy_id,
           (ids ->> a.door_id::text)::uuid
      FROM public.door_assignments a
     WHERE a.event_id = source
       AND ids ? a.member_id::text AND ids ? a.door_id::text;
  END IF;

  -- Point what the copy keeps of itself at its own rows. Ids are uuids, so
  -- replacing their text can't touch anything else.
  FOR pair IN SELECT key AS old_id, value AS new_id FROM jsonb_each_text(ids)
  LOOP
    UPDATE public.form_fields f
       SET show_if = replace(f.show_if::text, pair.old_id, pair.new_id)::jsonb
     WHERE f.event_id = copy_id AND f.show_if IS NOT NULL
       AND strpos(f.show_if::text, pair.old_id) > 0;
    UPDATE public.ticket_designs d
       SET layers = replace(d.layers::text, pair.old_id, pair.new_id)::jsonb
     WHERE d.event_id = copy_id AND strpos(d.layers::text, pair.old_id) > 0;
  END LOOP;

  -- No audit line: copying isn't a privileged action, and a line naming a
  -- draft would stop it ever being deleted (the log is append-only).
  RETURN copy_id;
END
$$;
