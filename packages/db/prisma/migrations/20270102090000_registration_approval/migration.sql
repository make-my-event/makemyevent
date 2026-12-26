-- Registration approval (scratch/approval-plan.md, step 1)
--
-- A ticket can need the host's approval. Registering for one makes a
-- pending application: no place held, no pass, no money. The team accepts
-- or rejects it (app.review_registration), with every decision kept in
-- registration_reviews.
--
--   accepted, free   confirmed at once, the pass sent: a place taken, so a
--                    full ticket refuses it (app.check_place_limits)
--   accepted, paid   an offer, as from the waiting list: status waitlisted,
--                    offer_expires_at by the ticket's offer_hours, approved_at
--                    set. The guest pays through the offer checkout
--                    (app.begin_offer_checkout) and the settle step confirms
--                    it, both unchanged; the offer holds its place meanwhile
--                    (app.held_places), so a full ticket refuses it too
--   rejected         an optional reason, and whether the guest may change
--                    their answers and send them again
--                    (app.resubmit_registration), back to pending
--
-- Pending and rejected never hold a place: places are counted on approval.
-- An approval ticket is one place a booking and keeps no waiting list, so
-- every application is one person's.

-- ---------------------------------------------------------------------------
-- The switch, on the ticket
-- ---------------------------------------------------------------------------

ALTER TABLE public.ticket_types
  ADD COLUMN needs_approval boolean NOT NULL DEFAULT false;
ALTER TABLE public.ticket_types
  ADD CONSTRAINT ticket_types_approval
  CHECK (NOT needs_approval OR (booking = 'one' AND NOT waitlist_enabled));
GRANT INSERT (needs_approval), UPDATE (needs_approval)
  ON public.ticket_types TO app_user;

DROP TRIGGER ticket_types_touch_updated_at ON public.ticket_types;
CREATE TRIGGER ticket_types_touch_updated_at
  BEFORE UPDATE OF name, price_minor, capacity, max_per_person,
    waitlist_enabled, invite_only, closed_at, "position", booking, team_min,
    team_max, available_from, available_until, hide_unavailable,
    waitlist_after, waitlist_auto, offer_hours, label, label_tone, category,
    regular_price_minor, show_after_ticket_id, show_if_field_id, show_if_op,
    show_if_values, needs_approval
  ON public.ticket_types
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- ---------------------------------------------------------------------------
-- The registration: two more statuses, and the latest review
-- ---------------------------------------------------------------------------

ALTER TABLE public.registrations DROP CONSTRAINT registrations_status;
ALTER TABLE public.registrations ADD CONSTRAINT registrations_status
  CHECK (status IN ('confirmed', 'waitlisted', 'cancelled', 'pending', 'rejected'));

-- approved_at: accepted (a confirmed place, or an offer to pay for one).
-- review_reason and resubmit_allowed: the latest rejection, as the guest
-- sees it; cleared when they send their answers again or are accepted.
ALTER TABLE public.registrations
  ADD COLUMN approved_at timestamptz,
  ADD COLUMN review_reason text,
  ADD COLUMN resubmit_allowed boolean NOT NULL DEFAULT false;
ALTER TABLE public.registrations ADD CONSTRAINT registrations_review
  CHECK (
    (review_reason IS NULL OR (status = 'rejected'
       AND length(review_reason) BETWEEN 1 AND 500
       AND review_reason = btrim(review_reason)))
    AND (NOT resubmit_allowed OR status = 'rejected')
    AND (approved_at IS NULL OR status NOT IN ('pending', 'rejected'))
  );

CREATE INDEX registrations_review_queue_idx ON public.registrations
  (event_id, created_at, id) WHERE status = 'pending';

-- Pending and rejected are reached only through registering, reviewing and
-- resubmitting, so every decision is in the history: the team's own row
-- edits can cancel an application, never accept or reject one.
CREATE FUNCTION app.guard_review_status() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'rejected' OR (NEW.status = 'pending' AND NEW.source <> 'self')
       OR NEW.approved_at IS NOT NULL OR NEW.resubmit_allowed
       OR NEW.review_reason IS NOT NULL THEN
      RAISE EXCEPTION 'review: use accept or reject' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF current_setting('app.reviewing', true) IS NOT DISTINCT FROM NEW.id::text THEN
    RETURN NEW;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status
     AND (OLD.status IN ('pending', 'rejected') OR NEW.status IN ('pending', 'rejected'))
     AND NEW.status <> 'cancelled' THEN
    RAISE EXCEPTION 'review: use accept or reject' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.approved_at IS DISTINCT FROM OLD.approved_at
     OR NEW.review_reason IS DISTINCT FROM OLD.review_reason
     OR NEW.resubmit_allowed IS DISTINCT FROM OLD.resubmit_allowed THEN
    IF NEW.status = 'cancelled' AND NEW.approved_at IS NOT DISTINCT FROM OLD.approved_at THEN
      -- Cancelling a rejected application clears what the guest was told.
      NULL;
    ELSE
      RAISE EXCEPTION 'review: use accept or reject' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER registrations_guard_review
  BEFORE INSERT OR UPDATE OF status, approved_at, review_reason, resubmit_allowed
  ON public.registrations
  FOR EACH ROW EXECUTE FUNCTION app.guard_review_status();

-- A cancelled application keeps no rejection for the guest to read.
CREATE FUNCTION app.clear_review_on_cancel() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF NEW.status = 'cancelled' THEN
    NEW.review_reason := NULL;
    NEW.resubmit_allowed := false;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER registrations_clear_review
  BEFORE UPDATE OF status ON public.registrations
  FOR EACH ROW EXECUTE FUNCTION app.clear_review_on_cancel();

-- ---------------------------------------------------------------------------
-- The history: append only
-- ---------------------------------------------------------------------------

CREATE TABLE public.registration_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  registration_id uuid NOT NULL,
  event_id uuid NOT NULL,
  decision text NOT NULL,
  reason text,
  resubmit_allowed boolean NOT NULL DEFAULT false,
  -- On resubmitted: the answers they replaced.
  answers jsonb,
  decided_by uuid,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT registration_reviews_registration_fkey
    FOREIGN KEY (registration_id, event_id)
    REFERENCES public.registrations (id, event_id) ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT registration_reviews_decided_by_fkey
    FOREIGN KEY (decided_by) REFERENCES public.users (id) ON DELETE SET NULL ON UPDATE NO ACTION,
  CONSTRAINT registration_reviews_decision
    CHECK (decision IN ('accepted', 'rejected', 'resubmitted')),
  CONSTRAINT registration_reviews_reason
    CHECK (reason IS NULL OR (decision = 'rejected'
      AND length(reason) BETWEEN 1 AND 500 AND reason = btrim(reason))),
  CONSTRAINT registration_reviews_resubmit
    CHECK (NOT resubmit_allowed OR decision = 'rejected'),
  CONSTRAINT registration_reviews_answers
    CHECK ((answers IS NULL) = (decision <> 'resubmitted')
      AND (answers IS NULL OR jsonb_typeof(answers) = 'array'))
);
CREATE INDEX registration_reviews_registration_id_created_at_idx
  ON public.registration_reviews (registration_id, created_at);
CREATE INDEX registration_reviews_event_id_idx ON public.registration_reviews (event_id);
CREATE INDEX registration_reviews_decided_by_idx ON public.registration_reviews (decided_by);

ALTER TABLE public.registration_reviews ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.registration_reviews TO app_user;
CREATE POLICY registration_reviews_select ON public.registration_reviews
  FOR SELECT TO app_user
  USING (event_id = ANY ((SELECT app.team_events())::uuid[]));

CREATE FUNCTION app.reviews_append_only() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  RAISE EXCEPTION 'review history is append only' USING ERRCODE = '42501';
END
$$;
CREATE TRIGGER registration_reviews_append_only
  BEFORE UPDATE ON public.registration_reviews
  FOR EACH ROW EXECUTE FUNCTION app.reviews_append_only();

-- ---------------------------------------------------------------------------
-- Accepting and rejecting
-- ---------------------------------------------------------------------------

-- outcome: confirmed (free: send the pass), offered (paid: send the pay
-- link, by offer_expires_at) or rejected (tell them, with the reason).
CREATE FUNCTION app.review_registration(
  p_registration uuid,
  p_accept boolean,
  p_reason text DEFAULT NULL,
  p_allow_resubmit boolean DEFAULT false
)
  RETURNS TABLE (outcome text, registration_id uuid, event_id uuid,
    ticket_code text, attendee_name text, attendee_email text,
    ticket_name text, price_minor bigint, offer_expires_at timestamptz)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  r public.registrations%ROWTYPE;
  ev public.events%ROWTYPE;
  tk public.ticket_types%ROWTYPE;
  reason_clean text := nullif(btrim(coalesce(p_reason, '')), '');
  ends timestamptz;
  result text;
BEGIN
  IF p_accept IS NULL OR p_allow_resubmit IS NULL
     OR (p_accept AND (reason_clean IS NOT NULL OR p_allow_resubmit))
     OR length(reason_clean) > 500 THEN
    RAISE EXCEPTION 'review: bad input' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO r FROM public.registrations x WHERE x.id = p_registration;
  IF NOT FOUND OR NOT app.manages_event(r.event_id) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO ev FROM public.events e WHERE e.id = r.event_id FOR NO KEY UPDATE;
  SELECT * INTO r FROM public.registrations x WHERE x.id = p_registration FOR UPDATE;
  SELECT * INTO tk FROM public.ticket_types t WHERE t.id = r.ticket_type_id;

  IF p_accept THEN
    IF r.status NOT IN ('pending', 'rejected') THEN
      RAISE EXCEPTION 'review: not pending' USING ERRCODE = 'P0001';
    END IF;
    IF ev.status <> 'published' THEN
      RAISE EXCEPTION 'review: event closed' USING ERRCODE = 'P0001';
    END IF;
    PERFORM set_config('app.reviewing', r.id::text, true);
    IF tk.price_minor = 0 THEN
      -- A place taken: app.check_place_limits refuses it past the limits.
      UPDATE public.registrations x
         SET status = 'confirmed', ticket_sent_at = now(), approved_at = now(),
             review_reason = NULL, resubmit_allowed = false
       WHERE x.id = r.id;
      result := 'confirmed';
    ELSE
      IF coalesce(app.free_places(tk), 1) < 1 THEN
        RAISE EXCEPTION 'ticket full' USING ERRCODE = '23514';
      END IF;
      ends := now() + make_interval(hours => tk.offer_hours);
      UPDATE public.registrations x
         SET status = 'waitlisted', approved_at = now(),
             offer_expires_at = ends, offer_sent_at = NULL, offer_lapsed_at = NULL,
             review_reason = NULL, resubmit_allowed = false
       WHERE x.id = r.id;
      result := 'offered';
    END IF;
  ELSE
    IF r.status <> 'pending' THEN
      RAISE EXCEPTION 'review: not pending' USING ERRCODE = 'P0001';
    END IF;
    PERFORM set_config('app.reviewing', r.id::text, true);
    UPDATE public.registrations x
       SET status = 'rejected', review_reason = reason_clean,
           resubmit_allowed = p_allow_resubmit
     WHERE x.id = r.id;
    result := 'rejected';
  END IF;
  PERFORM set_config('app.reviewing', '', true);

  INSERT INTO public.registration_reviews
    (registration_id, event_id, decision, reason, resubmit_allowed, decided_by)
  VALUES (r.id, r.event_id, CASE WHEN p_accept THEN 'accepted' ELSE 'rejected' END,
    reason_clean, p_allow_resubmit, app.current_user_id());
  INSERT INTO public.audit_log (event_id, action, target_id, details)
  VALUES (r.event_id, CASE WHEN p_accept THEN 'guest.accepted' ELSE 'guest.rejected' END,
    r.id::text, jsonb_build_object('ticket', r.ticket_type_id,
      'resubmit', p_allow_resubmit, 'until', ends));

  RETURN QUERY SELECT result, r.id, r.event_id, r.ticket_code, r.attendee_name,
    r.attendee_email, tk.name, tk.price_minor, ends;
END
$$;
REVOKE ALL ON FUNCTION app.review_registration(uuid, boolean, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.review_registration(uuid, boolean, text, boolean) TO app_user;

-- ---------------------------------------------------------------------------
-- Sending the answers again, after a rejection that allows it
-- ---------------------------------------------------------------------------

-- Called with the ids from the guest's signed ticket link, as
-- app.claim_offer is. The email stays the one they applied with; the name
-- and the answers are replaced, the old answers kept in the history, and
-- the application is pending again.
CREATE FUNCTION app.resubmit_registration(
  p_registration uuid,
  p_event uuid,
  p_name text,
  p_answers jsonb
)
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  ev public.events%ROWTYPE;
  r public.registrations%ROWTYPE;
  tk public.ticket_types%ROWTYPE;
  name_clean text := btrim(coalesce(p_name, ''));
  before jsonb;
BEGIN
  IF length(name_clean) NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION 'registration: bad input' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO ev FROM public.events e WHERE e.id = p_event FOR NO KEY UPDATE;
  SELECT * INTO r FROM public.registrations x
   WHERE x.id = p_registration AND x.event_id = p_event FOR UPDATE;
  IF NOT FOUND OR r.status <> 'rejected' OR NOT r.resubmit_allowed THEN
    RAISE EXCEPTION 'review: no resubmit' USING ERRCODE = 'P0001';
  END IF;
  IF ev.status <> 'published' THEN
    RAISE EXCEPTION 'review: event closed' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO tk FROM public.ticket_types t WHERE t.id = r.ticket_type_id;

  PERFORM app.check_answers(p_event, p_answers);
  PERFORM app.check_ticket_shown(tk, p_answers);
  -- The email is who applied: an answer to it can't change it.
  IF EXISTS (
    SELECT 1 FROM jsonb_to_recordset(p_answers) AS a(field_id uuid, value jsonb)
      JOIN public.form_fields f ON f.id = a.field_id AND f.core = 'email'
     WHERE lower(btrim(a.value #>> '{}')) IS DISTINCT FROM r.attendee_email
  ) THEN
    RAISE EXCEPTION 'registration: bad input' USING ERRCODE = 'P0001';
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object('field_id', a.field_id,
           'value', a.value, 'other_text', a.other_text) ORDER BY a.field_id), '[]'::jsonb)
    INTO before
    FROM public.registration_answers a WHERE a.registration_id = r.id;
  DELETE FROM public.registration_answers a WHERE a.registration_id = r.id;
  INSERT INTO public.registration_answers
    (registration_id, event_id, field_id, value, other_text)
  SELECT r.id, p_event, a.field_id, a.value, a.other_text
    FROM jsonb_to_recordset(p_answers) AS a(field_id uuid, value jsonb, other_text text);

  PERFORM set_config('app.reviewing', r.id::text, true);
  UPDATE public.registrations x
     SET status = 'pending', attendee_name = name_clean,
         review_reason = NULL, resubmit_allowed = false
   WHERE x.id = r.id;
  PERFORM set_config('app.reviewing', '', true);

  INSERT INTO public.registration_reviews
    (registration_id, event_id, decision, answers, decided_by)
  VALUES (r.id, p_event, 'resubmitted', before, app.current_user_id());
END
$$;
REVOKE ALL ON FUNCTION app.resubmit_registration(uuid, uuid, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.resubmit_registration(uuid, uuid, text, jsonb) TO app_user;

-- What the guest's ticket page shows about an application, from the ids in
-- their signed link (as app.ticket_view): accepted or not, the reason given,
-- and, only while they may apply again, the event's questions and their
-- answers to fill the form with. Null for a registration not found.
CREATE FUNCTION app.application_view(p_registration uuid, p_event uuid)
  RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT jsonb_build_object(
      'status', r.status,
      'ticketName', t.name,
      'priceMinor', t.price_minor,
      'needsApproval', t.needs_approval,
      'approved', r.approved_at IS NOT NULL,
      'reason', CASE WHEN r.status = 'rejected' THEN r.review_reason END,
      'resubmit', r.status = 'rejected' AND r.resubmit_allowed,
      'eventOpen', e.status = 'published',
      'ticketId', r.ticket_type_id,
      'name', r.attendee_name,
      'email', r.attendee_email,
      'timeZone', e.time_zone,
      'questions', CASE WHEN r.status = 'rejected' AND r.resubmit_allowed THEN (
        SELECT coalesce(jsonb_agg(jsonb_build_object(
          'id', f.id, 'kind', f.kind, 'core', f.core, 'label', f.label,
          'placeholder', f.placeholder, 'help', f.help,
          'required', f.required, 'settings', f.settings, 'showIf', f.show_if
        ) ORDER BY f.position), '[]'::jsonb)
        FROM public.form_fields f
        WHERE f.event_id = e.id AND f.archived_at IS NULL
      ) END,
      'answers', CASE WHEN r.status = 'rejected' AND r.resubmit_allowed THEN (
        SELECT coalesce(jsonb_object_agg(a.field_id, jsonb_build_object(
          'value', a.value, 'otherText', a.other_text
        )), '{}'::jsonb)
        FROM public.registration_answers a WHERE a.registration_id = r.id
      ) END
    )
    FROM public.registrations r
    JOIN public.ticket_types t ON t.id = r.ticket_type_id AND t.event_id = r.event_id
    JOIN public.events e ON e.id = r.event_id
    WHERE r.id = p_registration AND r.event_id = p_event
  $$;
REVOKE ALL ON FUNCTION app.application_view(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.application_view(uuid, uuid) TO app_user;

-- ---------------------------------------------------------------------------
-- Registering, checking out, the waiting list's mail, copying an event
-- ---------------------------------------------------------------------------

-- register_self: an approval ticket makes a pending application, paid or
-- free, with no pass sent (outcome pending). Otherwise as
-- 20270101100000_ticket_show_rules.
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
  -- An application for a ticket that needs approval is free to send,
  -- paid or not: a paid one is paid for once accepted (an offer).
  IF tk.price_minor <> 0 AND NOT p_waitlist AND NOT tk.needs_approval THEN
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
       CASE WHEN p_waitlist THEN 'waitlisted' WHEN tk.needs_approval THEN 'pending'
         ELSE 'confirmed' END, 'self',
       CASE WHEN p_waitlist OR tk.needs_approval THEN NULL ELSE now() END,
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
      CASE WHEN p_waitlist THEN 'waitlisted' WHEN tk.needs_approval THEN 'pending'
           ELSE 'registered' END,
      NOT p_waitlist AND NOT tk.needs_approval, seat_name, seat_email;
  END LOOP;
END
$function$;

-- begin_checkout: never for an approval ticket, which is applied for free
-- and paid for once accepted. Otherwise as 20270101100000_ticket_show_rules.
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

-- waitlist_due: an accepted application's offer is mailed by the team's
-- accept, not as a place from the waiting list. Otherwise as
-- 20261218110000_waitlist_offers.
CREATE OR REPLACE FUNCTION app.waitlist_due(p_event uuid)
 RETURNS TABLE(registration_id uuid, event_id uuid, ticket_name text, price_minor bigint, attendee_name text, attendee_email text, offer_expires_at timestamp with time zone, event_title text, starts_at timestamp with time zone, time_zone text, key_version integer, next_end timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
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
     WHERE r.event_id = p_event AND r.status = 'waitlisted' AND r.approved_at IS NULL
       AND r.offer_lapsed_at IS NULL AND r.offer_expires_at > now()
       AND r.offer_sent_at IS NULL
    UNION ALL
    -- One more row, ids null, for when to come back.
    SELECT NULL, p_event, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
           NULL, min(r.offer_expires_at)
      FROM public.registrations r
     WHERE r.event_id = p_event AND r.status = 'waitlisted' AND r.approved_at IS NULL
       AND r.offer_lapsed_at IS NULL AND r.offer_expires_at > now()
    HAVING min(r.offer_expires_at) IS NOT NULL;
END
$function$;

-- duplicate_event: the copy needs approval where the original did.
-- Otherwise as 20270101090000_ticket_presentation.
CREATE OR REPLACE FUNCTION app.duplicate_event(source uuid, new_slug text, new_title text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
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
    INSERT INTO public.events (id, host_user_id, organization_id, slug, title, about, format,
      venue_name, venue_address, venue_city, venue_lat, venue_lng, online_url,
      time_zone, capacity, currency, logo_path, poster_path, poster_alt,
      status, listed, tickets_first, checkout_enabled)
    VALUES (copy_id, me, ev.organization_id, new_slug, new_title,
      CASE WHEN ev.about IS NULL THEN NULL
        ELSE replace(ev.about::text, old_prefix, new_prefix)::jsonb END,
      ev.format, ev.venue_name, ev.venue_address, ev.venue_city,
      ev.venue_lat, ev.venue_lng, ev.online_url, ev.time_zone, ev.capacity,
      ev.currency,
      -- Whatever folder the original's files are in, the copy's are in its own.
      regexp_replace(ev.logo_path, '^events/[^/]+/', new_prefix),
      regexp_replace(ev.poster_path, '^events/[^/]+/', new_prefix),
      ev.poster_alt, 'draft', ev.listed, ev.tickets_first,
      ev.checkout_enabled);
  EXCEPTION WHEN unique_violation THEN
    RETURN NULL;
  END;

  INSERT INTO public.event_links (event_id, kind, url, position)
  SELECT copy_id, l.kind, l.url, l.position
    FROM public.event_links l WHERE l.event_id = source;

  -- Tickets, in their order, with fresh counts and open. Their release and
  -- question are set below, once every ticket and question has its new id.
  FOR pair IN
    SELECT t.id AS old_id, gen_random_uuid() AS new_id
      FROM public.ticket_types t WHERE t.event_id = source
  LOOP
    ids := ids || jsonb_build_object(pair.old_id::text, pair.new_id::text);
    INSERT INTO public.ticket_types (id, event_id, name, price_minor, capacity,
      max_per_person, waitlist_enabled, invite_only, description, multi_day,
      transferable, position, fee_paid_by, booking, team_min, team_max,
      label, label_tone, category, regular_price_minor, needs_approval)
    SELECT pair.new_id, copy_id, t.name, t.price_minor, t.capacity,
      t.max_per_person, t.waitlist_enabled, t.invite_only, t.description,
      t.multi_day, t.transferable, t.position, t.fee_paid_by, t.booking,
      t.team_min, t.team_max, t.label, t.label_tone, t.category,
      t.regular_price_minor, t.needs_approval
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

  -- Releases and questions, on the copy's own tickets and questions. Option
  -- ids are kept as they are (the copied settings keep them too).
  UPDATE public.ticket_types n
     SET show_after_ticket_id = (ids ->> t.show_after_ticket_id::text)::uuid,
         show_if_field_id = (ids ->> t.show_if_field_id::text)::uuid,
         show_if_op = CASE WHEN ids ? t.show_if_field_id::text
                           THEN t.show_if_op END,
         show_if_values = CASE WHEN ids ? t.show_if_field_id::text
                               THEN t.show_if_values ELSE '{}' END
    FROM public.ticket_types t
   WHERE t.event_id = source
     AND n.id = (ids ->> t.id::text)::uuid
     AND (t.show_after_ticket_id IS NOT NULL OR t.show_if_field_id IS NOT NULL);

  -- Pass designs. An organizer's own artwork is named in the copy's folder;
  -- the server copies the file there (duplicate-event-action.ts).
  INSERT INTO public.ticket_designs (ticket_type_id, event_id, base, accent,
    layers, image_path, image_tone)
  SELECT (ids ->> d.ticket_type_id::text)::uuid, copy_id, d.base, d.accent,
    d.layers, regexp_replace(d.image_path, '^events/[^/]+/', new_prefix),
    d.image_tone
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
$function$;

-- cancel_self and can_cancel_self: an application still pending can be
-- withdrawn, paid or not, as a place on the waiting list can: no money has
-- moved. Otherwise as 20261218120000_guest_cancel.
CREATE OR REPLACE FUNCTION app.cancel_self(p_registration uuid, p_event uuid)
 RETURNS TABLE(was_waiting boolean, attendee_name text, attendee_email text, ticket_name text, event_title text, starts_at timestamp with time zone, time_zone text, host_email text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  ev public.events%ROWTYPE;
  r public.registrations%ROWTYPE;
  tk public.ticket_types%ROWTYPE;
BEGIN
  -- The event first, as every change to places takes it.
  SELECT * INTO ev FROM public.events e WHERE e.id = p_event FOR NO KEY UPDATE;
  SELECT * INTO r FROM public.registrations x
   WHERE x.id = p_registration AND x.event_id = p_event FOR UPDATE;
  IF NOT FOUND OR r.status = 'cancelled' THEN
    RAISE EXCEPTION 'cancel: gone' USING ERRCODE = 'P0001';
  END IF;
  IF ev.status <> 'published'
     OR (ev.starts_at IS NOT NULL AND now() >= ev.starts_at) THEN
    RAISE EXCEPTION 'cancel: started' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM public.check_ins c WHERE c.registration_id = r.id) THEN
    RAISE EXCEPTION 'cancel: checked in' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO tk FROM public.ticket_types t WHERE t.id = r.ticket_type_id;
  IF r.status NOT IN ('waitlisted', 'pending') THEN
    IF r.team_name IS NOT NULL THEN
      RAISE EXCEPTION 'cancel: team' USING ERRCODE = 'P0001';
    END IF;
    IF (tk.price_minor <> 0 AND r.paid_how IS DISTINCT FROM 'complimentary')
       OR r.paid_amount_minor IS NOT NULL
       OR EXISTS (SELECT 1 FROM public.orders o
                   WHERE o.registration_id = r.id OR o.id = r.booking_id) THEN
      RAISE EXCEPTION 'cancel: paid' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  UPDATE public.registrations SET status = 'cancelled' WHERE id = r.id;
  INSERT INTO public.audit_log (event_id, action, target_id, details)
  VALUES (p_event, 'guest.self_cancel', r.id::text,
    jsonb_build_object('ticket', r.ticket_type_id, 'was', r.status));

  RETURN QUERY
    SELECT r.status = 'waitlisted', r.attendee_name, r.attendee_email, tk.name,
           ev.title, ev.starts_at, ev.time_zone, u.email
      FROM public.users u WHERE u.id = ev.host_user_id;
END
$function$;

CREATE OR REPLACE FUNCTION app.can_cancel_self(p_registration uuid, p_event uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
    SELECT r.status <> 'cancelled'
       AND e.status = 'published'
       AND (e.starts_at IS NULL OR now() < e.starts_at)
       AND NOT EXISTS (SELECT 1 FROM public.check_ins c WHERE c.registration_id = r.id)
       AND (r.status IN ('waitlisted', 'pending')
            OR (r.team_name IS NULL
                AND (t.price_minor = 0 OR r.paid_how = 'complimentary')
                AND r.paid_amount_minor IS NULL
                AND NOT EXISTS (SELECT 1 FROM public.orders o
                                 WHERE o.registration_id = r.id OR o.id = r.booking_id)))
      FROM public.registrations r
      JOIN public.events e ON e.id = r.event_id
      JOIN public.ticket_types t ON t.id = r.ticket_type_id
     WHERE r.id = p_registration AND r.event_id = p_event
  $function$;

-- ---------------------------------------------------------------------------
-- Access
-- ---------------------------------------------------------------------------

-- Prisma names resubmit_allowed on every insert (its default, false);
-- app.guard_review_status refuses anything else.
GRANT INSERT (resubmit_allowed) ON public.registrations TO app_user;

-- Trigger functions: nobody calls these directly.
REVOKE ALL ON FUNCTION app.guard_review_status() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.clear_review_on_cancel() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.reviews_append_only() FROM PUBLIC;

-- Supabase's API roles get every new table by default: not this one.
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.registration_reviews FROM %I', r);
    END IF;
  END LOOP;
END
$$;
