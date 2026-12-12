-- ---------------------------------------------------------------------------
-- Waiting lists: offers, as Humanitix's and Accelevents' work
--
-- ticket_types
--   waitlist_after   "Waitlist on": after this many places, everyone joins
--                    the waiting list, even with places left (MakeMyPass's
--                    auto-waitlisting); empty, only when it's full
--   waitlist_auto    a freed place is offered to the next person at once
--                    (Automatic); off, the team offers places from Guests
--                    (Manual)
--   offer_hours      how long an offer holds its place: 24 by default, as
--                    Humanitix's
--
-- registrations (a waitlisted one)
--   offer_expires_at  offered a place, held for them until then; they claim
--                     it from their ticket page (free), or pay for it there
--   offer_sent_at     the offer emailed
--   offer_lapsed_at   not claimed in time: they keep their place in the
--                     queue but are passed over until the team offers again
--
-- orders.offer_registration_id: a payment for an offered place. Settling it
-- confirms that waitlisted place instead of making a new one.
--
-- The rules, all under the event's lock:
--   * the queue is first come, first served (created_at, id);
--   * while anyone is waiting (not lapsed), the ticket isn't sold to anyone
--     else: a freed place goes to the list first (Tito, Humanitix);
--   * an offer holds its place (app.held_places), as an unpaid order does;
--   * an offer whose time has passed lapses, unless its payment is under
--     way; app.make_offers() lapses those and, in Automatic, offers the
--     places now free to the next people.
--
-- The app runs app.waitlist_due() whenever a place may have freed (a guest
-- cancelled, limits raised, an order ended) and when each offer ends, and
-- emails the offers it returns. It runs as app_payments, so no visitor can
-- make offers or mark them sent.
-- ---------------------------------------------------------------------------

ALTER TABLE "ticket_types"
  ADD COLUMN "waitlist_after" integer,
  ADD COLUMN "waitlist_auto" boolean NOT NULL DEFAULT false,
  ADD COLUMN "offer_hours" smallint NOT NULL DEFAULT 24,
  ADD CONSTRAINT "ticket_types_waitlist" CHECK (
    (waitlist_after IS NULL OR waitlist_after BETWEEN 1 AND 1000000)
    AND offer_hours BETWEEN 1 AND 168);

GRANT INSERT (waitlist_after, waitlist_auto, offer_hours),
  UPDATE (waitlist_after, waitlist_auto, offer_hours)
  ON "ticket_types" TO app_user;

DROP TRIGGER ticket_types_touch_updated_at ON "ticket_types";
CREATE TRIGGER ticket_types_touch_updated_at
  BEFORE UPDATE OF name, price_minor, capacity, max_per_person,
    waitlist_enabled, invite_only, closed_at, position, booking, team_min,
    team_max, available_from, available_until, hide_unavailable,
    waitlist_after, waitlist_auto, offer_hours
  ON "ticket_types"
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

ALTER TABLE "registrations"
  ADD COLUMN "offer_expires_at" timestamptz,
  ADD COLUMN "offer_sent_at" timestamptz,
  ADD COLUMN "offer_lapsed_at" timestamptz,
  ADD CONSTRAINT "registrations_offer" CHECK (
    status = 'waitlisted'
    OR (offer_expires_at IS NULL AND offer_sent_at IS NULL
        AND offer_lapsed_at IS NULL));

-- The queue, in order, per ticket.
CREATE INDEX "registrations_waitlist_queue_idx" ON "registrations"
  ("ticket_type_id", "created_at", "id") WHERE status = 'waitlisted';

-- Leaving the list (given a place, cancelled) ends any offer.
CREATE FUNCTION app.clear_offer() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF NEW.status <> 'waitlisted' THEN
    NEW.offer_expires_at := NULL;
    NEW.offer_sent_at := NULL;
    NEW.offer_lapsed_at := NULL;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.clear_offer() FROM PUBLIC;

CREATE TRIGGER registrations_clear_offer
  BEFORE UPDATE OF status ON "registrations"
  FOR EACH ROW EXECUTE FUNCTION app.clear_offer();

ALTER TABLE "orders"
  ADD COLUMN "offer_registration_id" uuid
    REFERENCES "registrations"("id") ON DELETE RESTRICT;
CREATE INDEX "orders_offer_registration_id_idx" ON "orders"("offer_registration_id");

-- Places held but not yet confirmed: unpaid orders, and offers. A payment
-- for an offer holds nothing more than the offer already does.
CREATE OR REPLACE FUNCTION app.held_places(p_event uuid, p_ticket uuid)
  RETURNS TABLE (ticket_held bigint, event_held bigint)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT o.ticket_held + f.ticket_held, o.event_held + f.event_held
      FROM (SELECT coalesce(sum(o.quantity) FILTER (WHERE o.ticket_type_id = p_ticket), 0)::bigint AS ticket_held,
                   coalesce(sum(o.quantity), 0)::bigint AS event_held
              FROM public.orders o
             WHERE o.event_id = p_event AND o.status = 'pending'
               AND o.expires_at > now() AND o.offer_registration_id IS NULL) o,
           (SELECT count(*) FILTER (WHERE r.ticket_type_id = p_ticket) AS ticket_held,
                   count(*) AS event_held
              FROM public.registrations r
             WHERE r.event_id = p_event AND r.status = 'waitlisted'
               AND r.offer_lapsed_at IS NULL AND r.offer_expires_at > now()) f
  $$;

-- Places free on a ticket now, on its own limit and the event's; null for
-- no limit at all.
CREATE FUNCTION app.free_places(tk public.ticket_types) RETURNS bigint
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  held record;
  ticket_taken bigint;
  event_limit bigint;
  event_taken bigint;
  free bigint;
BEGIN
  SELECT * INTO held FROM app.held_places(tk.event_id, tk.id);
  SELECT t.registered_count INTO ticket_taken FROM public.ticket_types t
   WHERE t.id = tk.id;
  IF tk.capacity IS NOT NULL THEN
    free := tk.capacity - ticket_taken - held.ticket_held;
  END IF;
  SELECT e.capacity INTO event_limit FROM public.events e WHERE e.id = tk.event_id;
  IF event_limit IS NOT NULL THEN
    SELECT coalesce(sum(t.registered_count), 0) INTO event_taken
      FROM public.ticket_types t WHERE t.event_id = tk.event_id;
    free := least(coalesce(free, event_limit), event_limit - event_taken - held.event_held);
  END IF;
  RETURN free;
END
$$;

-- Whether someone registering now must join the waiting list instead:
-- people are waiting (not lapsed), or "Waitlist on" is reached.
CREATE FUNCTION app.waiting_first(tk public.ticket_types) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  held record;
  taken bigint;
BEGIN
  IF NOT tk.waitlist_enabled OR tk.booking = 'team' THEN
    RETURN false;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.registrations r
     WHERE r.ticket_type_id = tk.id AND r.status = 'waitlisted'
       AND r.offer_lapsed_at IS NULL
  ) THEN
    RETURN true;
  END IF;
  IF tk.waitlist_after IS NULL THEN
    RETURN false;
  END IF;
  SELECT * INTO held FROM app.held_places(tk.event_id, tk.id);
  SELECT t.registered_count INTO taken FROM public.ticket_types t WHERE t.id = tk.id;
  RETURN taken + held.ticket_held >= tk.waitlist_after;
END
$$;

-- Lapses this ticket's offers whose time has passed (none with a payment
-- under way) and, in Automatic, offers the free places to the next people
-- in the queue. The caller holds the event's lock. How many were offered.
CREATE FUNCTION app.make_offers(p_ticket uuid) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  tk public.ticket_types%ROWTYPE;
  ev public.events%ROWTYPE;
  free bigint;
  offered integer;
BEGIN
  SELECT * INTO tk FROM public.ticket_types t WHERE t.id = p_ticket;
  IF NOT FOUND THEN
    RETURN 0;
  END IF;
  SELECT * INTO ev FROM public.events e WHERE e.id = tk.event_id;

  UPDATE public.registrations r SET offer_lapsed_at = now()
   WHERE r.ticket_type_id = p_ticket AND r.status = 'waitlisted'
     AND r.offer_lapsed_at IS NULL AND r.offer_expires_at <= now()
     AND NOT EXISTS (
       SELECT 1 FROM public.orders o
        WHERE o.offer_registration_id = r.id AND o.status = 'pending'
          AND o.expires_at > now());

  IF NOT tk.waitlist_enabled OR NOT tk.waitlist_auto OR tk.booking = 'team'
     OR tk.closed_at IS NOT NULL OR ev.status <> 'published'
     OR (ev.starts_at IS NOT NULL AND now() >= ev.starts_at) THEN
    RETURN 0;
  END IF;
  -- No limit anywhere: everyone waiting, a thousand at a time.
  free := coalesce(app.free_places(tk), 1000);
  IF free <= 0 THEN
    RETURN 0;
  END IF;

  WITH next AS (
    SELECT r.id FROM public.registrations r
     WHERE r.ticket_type_id = p_ticket AND r.status = 'waitlisted'
       AND r.offer_expires_at IS NULL AND r.offer_lapsed_at IS NULL
     ORDER BY r.created_at, r.id
     LIMIT free
       FOR UPDATE
  )
  UPDATE public.registrations r
     SET offer_expires_at = now() + make_interval(hours => tk.offer_hours),
         offer_sent_at = NULL
    FROM next WHERE r.id = next.id;
  GET DIAGNOSTICS offered = ROW_COUNT;
  RETURN offered;
END
$$;

-- For the app: brings every waiting list at the event up to date, then
-- the offers still to email, and when each ends, with what the email
-- says (app_payments reads no table). next_end: the soonest live offer's
-- end, sent or not, for the app to come back then.
CREATE FUNCTION app.waitlist_due(p_event uuid)
  RETURNS TABLE (registration_id uuid, event_id uuid, ticket_name text,
    price_minor bigint, attendee_name text, attendee_email text,
    offer_expires_at timestamptz, event_title text, starts_at timestamptz,
    time_zone text, key_version integer, next_end timestamptz)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  t uuid;
BEGIN
  PERFORM 1 FROM public.events e WHERE e.id = p_event FOR NO KEY UPDATE;
  FOR t IN
    SELECT tt.id FROM public.ticket_types tt
     WHERE tt.event_id = p_event AND tt.waitlist_enabled
     ORDER BY tt.position, tt.id
  LOOP
    PERFORM app.make_offers(t);
  END LOOP;
  RETURN QUERY
    SELECT r.id, r.event_id, tt.name, tt.price_minor, r.attendee_name,
           r.attendee_email, r.offer_expires_at, e.title, e.starts_at,
           e.time_zone, e.ticket_key_version, NULL::timestamptz
      FROM public.registrations r
      JOIN public.ticket_types tt ON tt.id = r.ticket_type_id
      JOIN public.events e ON e.id = r.event_id
     WHERE r.event_id = p_event AND r.status = 'waitlisted'
       AND r.offer_lapsed_at IS NULL AND r.offer_expires_at > now()
       AND r.offer_sent_at IS NULL
    UNION ALL
    -- One more row, ids null, for when to come back.
    SELECT NULL, p_event, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
           NULL, min(r.offer_expires_at)
      FROM public.registrations r
     WHERE r.event_id = p_event AND r.status = 'waitlisted'
       AND r.offer_lapsed_at IS NULL AND r.offer_expires_at > now()
    HAVING min(r.offer_expires_at) IS NOT NULL;
END
$$;

CREATE FUNCTION app.mark_offer_sent(p_registration uuid) RETURNS void
  LANGUAGE sql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    UPDATE public.registrations SET offer_sent_at = now()
     WHERE id = p_registration AND status = 'waitlisted'
       AND offer_expires_at > now()
  $$;

-- The team offers a place by hand (Manual, or anyone in the queue): to
-- someone waiting, or again to one whose offer lapsed. Only with a place
-- free for them, as Accelevents' release: raise the limit first.
CREATE FUNCTION app.offer_place(p_registration uuid) RETURNS timestamptz
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  r public.registrations%ROWTYPE;
  tk public.ticket_types%ROWTYPE;
  ends timestamptz;
BEGIN
  SELECT * INTO r FROM public.registrations x WHERE x.id = p_registration;
  IF NOT FOUND OR NOT app.manages_event(r.event_id) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.events e WHERE e.id = r.event_id FOR NO KEY UPDATE;
  SELECT * INTO r FROM public.registrations x WHERE x.id = p_registration FOR UPDATE;
  IF r.status <> 'waitlisted' THEN
    RAISE EXCEPTION 'waitlist: not waiting' USING ERRCODE = 'P0001';
  END IF;
  IF r.offer_lapsed_at IS NULL AND r.offer_expires_at > now() THEN
    RETURN r.offer_expires_at;
  END IF;
  SELECT * INTO tk FROM public.ticket_types t WHERE t.id = r.ticket_type_id;
  IF coalesce(app.free_places(tk), 1) < 1 THEN
    RAISE EXCEPTION 'waitlist: no room' USING ERRCODE = 'P0001';
  END IF;
  ends := now() + make_interval(hours => tk.offer_hours);
  UPDATE public.registrations
     SET offer_expires_at = ends, offer_sent_at = NULL, offer_lapsed_at = NULL
   WHERE id = r.id;
  INSERT INTO public.audit_log (event_id, action, target_id, details)
  VALUES (r.event_id, 'waitlist.offer', r.id::text,
    jsonb_build_object('ticket', r.ticket_type_id, 'until', ends));
  RETURN ends;
END
$$;

-- An offer as its guest's ticket page shows it: null with none live.
-- Read as a visitor, by the registration and event from the page's signed
-- link, as app.ticket_view is.
CREATE FUNCTION app.offer_view(p_registration uuid, p_event uuid)
  RETURNS TABLE (offer_expires_at timestamptz, lapsed boolean,
    price_minor bigint, fee_paid_by text, currency text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT r.offer_expires_at,
           r.offer_lapsed_at IS NOT NULL
             OR (r.offer_expires_at <= now() AND NOT EXISTS (
               SELECT 1 FROM public.orders o
                WHERE o.offer_registration_id = r.id AND o.status = 'pending'
                  AND o.expires_at > now())),
           tt.price_minor, tt.fee_paid_by, e.currency
      FROM public.registrations r
      JOIN public.ticket_types tt ON tt.id = r.ticket_type_id
      JOIN public.events e ON e.id = r.event_id
     WHERE r.id = p_registration AND r.event_id = p_event
       AND r.status = 'waitlisted' AND r.offer_expires_at IS NOT NULL
  $$;

-- Claiming a free offered place, from the guest's ticket page.
CREATE FUNCTION app.claim_offer(p_registration uuid, p_event uuid)
  RETURNS TABLE (registration_id uuid, ticket_code text, attendee_name text,
    attendee_email text, ticket_name text)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  ev public.events%ROWTYPE;
  r public.registrations%ROWTYPE;
  tk public.ticket_types%ROWTYPE;
BEGIN
  SELECT * INTO ev FROM public.events e WHERE e.id = p_event FOR NO KEY UPDATE;
  SELECT * INTO r FROM public.registrations x
   WHERE x.id = p_registration AND x.event_id = p_event FOR UPDATE;
  IF NOT FOUND OR r.status <> 'waitlisted' OR r.offer_lapsed_at IS NOT NULL
     OR r.offer_expires_at IS NULL OR r.offer_expires_at <= now() THEN
    RAISE EXCEPTION 'waitlist: no offer' USING ERRCODE = 'P0001';
  END IF;
  IF ev.status <> 'published' THEN
    RAISE EXCEPTION 'waitlist: event closed' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO tk FROM public.ticket_types t WHERE t.id = r.ticket_type_id;
  IF tk.price_minor <> 0 THEN
    RAISE EXCEPTION 'waitlist: paid' USING ERRCODE = 'P0001';
  END IF;
  -- Registration closed, paused, the ticket closed or past its dates: as
  -- for anyone registering. Already let in, so an invitation isn't asked.
  PERFORM app.registration_gate(ev, tk, true);
  UPDATE public.registrations
     SET status = 'confirmed', ticket_sent_at = now()
   WHERE id = r.id;
  RETURN QUERY SELECT r.id, r.ticket_code, r.attendee_name, r.attendee_email,
    tk.name;
END
$$;

-- Paying for an offered place, from the guest's ticket page: an order for
-- that one place, its amounts worked out as checkout's are. A live one for
-- the same offer is resumed. While it is being paid, the offer doesn't
-- lapse; settling it confirms the waitlisted place (app.settle_payment).
CREATE FUNCTION app.begin_offer_checkout(p_registration uuid, p_event uuid)
  RETURNS TABLE (order_id uuid, outcome text, total_minor bigint,
    currency text, purchaser_phone text, expires_at timestamptz,
    payment_session_id text, attendee_name text, attendee_email text,
    ticket_name text)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  ev public.events%ROWTYPE;
  r public.registrations%ROWTYPE;
  tk public.ticket_types%ROWTYPE;
  pending public.orders%ROWTYPE;
  phone text;
  fee record;
  share bigint;
  total bigint;
  new_order public.orders%ROWTYPE;
BEGIN
  SELECT * INTO ev FROM public.events e WHERE e.id = p_event FOR NO KEY UPDATE;
  SELECT * INTO r FROM public.registrations x
   WHERE x.id = p_registration AND x.event_id = p_event FOR UPDATE;
  IF NOT FOUND OR r.status <> 'waitlisted' OR r.offer_lapsed_at IS NOT NULL
     OR r.offer_expires_at IS NULL THEN
    RAISE EXCEPTION 'waitlist: no offer' USING ERRCODE = 'P0001';
  END IF;
  IF ev.status <> 'published' THEN
    RAISE EXCEPTION 'waitlist: event closed' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO tk FROM public.ticket_types t WHERE t.id = r.ticket_type_id;
  IF tk.price_minor = 0 THEN
    RAISE EXCEPTION 'waitlist: free' USING ERRCODE = 'P0001';
  END IF;
  PERFORM app.registration_gate(ev, tk, true);
  IF ev.currency IS DISTINCT FROM 'INR' THEN
    RAISE EXCEPTION 'registration: currency' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO pending FROM public.orders o
   WHERE o.offer_registration_id = r.id AND o.status = 'pending'
     AND o.expires_at > now()
   ORDER BY o.created_at DESC
   LIMIT 1;
  IF FOUND AND pending.price_minor = tk.price_minor
     AND pending.fee_paid_by = tk.fee_paid_by THEN
    RETURN QUERY SELECT pending.id, 'resumed'::text, pending.total_minor,
      pending.currency, pending.purchaser_phone, pending.expires_at,
      pending.payment_session_id, r.attendee_name, r.attendee_email, tk.name;
    RETURN;
  END IF;
  -- Only a live offer starts a payment; one under way keeps it alive.
  IF r.offer_expires_at <= now() THEN
    RAISE EXCEPTION 'waitlist: no offer' USING ERRCODE = 'P0001';
  END IF;
  IF FOUND THEN
    UPDATE public.orders SET status = 'expired' WHERE id = pending.id;
  END IF;

  SELECT a.value #>> '{}' INTO phone
    FROM public.registration_answers a
   WHERE a.registration_id = r.id
     AND a.field_id = app.checkout_phone_field(p_event);
  IF phone IS NULL OR phone !~ '^\+[0-9]{8,15}$' THEN
    RAISE EXCEPTION 'registration: no phone' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO fee FROM app.paid_fee(tk.price_minor);
  IF tk.fee_paid_by = 'guest' THEN
    share := tk.price_minor;
    total := share + fee.gateway + fee.platform;
  ELSE
    total := tk.price_minor;
    share := total - fee.gateway - fee.platform;
  END IF;

  INSERT INTO public.orders
    (event_id, ticket_type_id, user_id, purchaser_name, purchaser_email,
     purchaser_phone, answers, currency, fee_paid_by, price_minor, quantity,
     gateway_fee_minor, platform_fee_minor, total_minor,
     organizer_share_minor, expires_at, offer_registration_id, invite_id)
  VALUES
    (p_event, tk.id, r.user_id, r.attendee_name, r.attendee_email, phone,
     '[]'::jsonb, ev.currency, tk.fee_paid_by, tk.price_minor, 1,
     fee.gateway, fee.platform, total, share, now() + interval '20 minutes',
     r.id, r.invite_id)
  RETURNING * INTO new_order;

  RETURN QUERY SELECT new_order.id, 'created'::text, new_order.total_minor,
    new_order.currency, new_order.purchaser_phone, new_order.expires_at,
    NULL::text, r.attendee_name, r.attendee_email, tk.name;
END
$$;

REVOKE ALL ON FUNCTION app.free_places(public.ticket_types),
  app.waiting_first(public.ticket_types), app.make_offers(uuid),
  app.waitlist_due(uuid), app.mark_offer_sent(uuid), app.offer_place(uuid),
  app.offer_view(uuid, uuid), app.claim_offer(uuid, uuid),
  app.begin_offer_checkout(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.waitlist_due(uuid), app.mark_offer_sent(uuid)
  TO app_payments;
GRANT EXECUTE ON FUNCTION app.offer_place(uuid), app.offer_view(uuid, uuid),
  app.claim_offer(uuid, uuid), app.begin_offer_checkout(uuid, uuid)
  TO app_user;

-- Settling: a payment for an offered place confirms that place; otherwise
-- as 20261207090000_advanced_settings.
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
  ELSIF o.offer_registration_id IS NOT NULL THEN
    -- A place offered from the waiting list: their own place, confirmed,
    -- rather than a new one. Gone (cancelled, or given away after the
    -- offer ended) or past the limits: paid_no_place, to be refunded.
    BEGIN
      UPDATE public.registrations r
         SET status = 'confirmed', ticket_sent_at = now(),
             user_id = coalesce(r.user_id, o.user_id)
       WHERE r.id = o.offer_registration_id AND r.status = 'waitlisted'
      RETURNING r.id INTO first_id;
      IF first_id IS NULL THEN
        reason := 'offer gone';
      END IF;
    EXCEPTION
      WHEN check_violation OR raise_exception OR foreign_key_violation THEN
        reason := SQLERRM;
        first_id := NULL;
    END;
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
-- Registering and checking out: people waiting, or "Waitlist on" reached,
-- send everyone else to the waiting list; a paid ticket's list is joined
-- through app.register_self. Otherwise as 20261218100000_ticket_invites.

CREATE OR REPLACE FUNCTION app.register_self(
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
$$;

CREATE OR REPLACE FUNCTION app.begin_checkout(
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

  -- People waiting come first, and past "Waitlist on" everyone waits.
  IF app.waiting_first(tk) THEN
    RAISE EXCEPTION 'registration: waitlist first' USING ERRCODE = 'P0001';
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
