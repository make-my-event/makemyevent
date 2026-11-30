-- The public event page: guests registering themselves, the rules for
-- publishing, and the hosts a visitor may see.
--
-- No new tables. Everything here is a rule the database keeps whatever path
-- a write comes by, so the page's server code is not the only guard.

-- ---------------------------------------------------------------------------
-- Publishing
--
-- events_public_is_complete (20261120130000) already asks a public event for
-- its dates, zone, currency and venue. The join link came later, with
-- online_url: an online or hybrid event must have it too, or its guests
-- would have nowhere to go. Nothing has been published before this
-- migration (no code set the status), so the rule holds for every row.
-- ---------------------------------------------------------------------------

ALTER TABLE "events"
  ADD CONSTRAINT "events_public_has_link" CHECK (
    status = 'draft' OR format = 'offline' OR online_url IS NOT NULL
  );

-- A file question can't be answered yet: uploads are not built. A form with
-- one would refuse every guest, so such an event can't be published, and a
-- published event can't be given one.
CREATE FUNCTION app.refuse_file_question_on_publish() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF NEW.status = 'published' AND OLD.status IS DISTINCT FROM 'published'
     AND EXISTS (
       SELECT 1 FROM public.form_fields f
       WHERE f.event_id = NEW.id AND f.kind = 'file' AND f.archived_at IS NULL
     ) THEN
    RAISE EXCEPTION 'form has a file question' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER events_publish_files
  BEFORE UPDATE OF status ON "events"
  FOR EACH ROW EXECUTE FUNCTION app.refuse_file_question_on_publish();

CREATE FUNCTION app.refuse_file_question_when_published() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF NEW.kind = 'file' AND NEW.archived_at IS NULL AND EXISTS (
       SELECT 1 FROM public.events e
       WHERE e.id = NEW.event_id AND e.status = 'published'
     ) THEN
    RAISE EXCEPTION 'file question on a published event' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER form_fields_no_file_when_published
  BEFORE INSERT OR UPDATE OF kind, archived_at ON "form_fields"
  FOR EACH ROW EXECUTE FUNCTION app.refuse_file_question_when_published();

-- When it went public, from the database's clock, and a line in the audit
-- log for each change, whoever made it and however.
CREATE FUNCTION app.stamp_publish() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- Made a draft. Publishing is a change made later, through the checks
    -- here, never a column set on the way in.
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'an event starts as a draft' USING ERRCODE = 'P0001';
    END IF;
    NEW.published_at := NULL;
  ELSIF NEW.status = 'published' AND OLD.status IS DISTINCT FROM 'published' THEN
    NEW.published_at := now();
  ELSE
    NEW.published_at := OLD.published_at;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER events_stamp_publish
  BEFORE INSERT OR UPDATE OF status, published_at ON "events"
  FOR EACH ROW EXECUTE FUNCTION app.stamp_publish();

CREATE FUNCTION app.audit_publish() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    INSERT INTO public.audit_log (event_id, action, target_id, details)
    VALUES (NEW.id, 'event.status', NEW.id::text,
      jsonb_build_object('from', OLD.status, 'to', NEW.status));
  END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER events_audit_publish
  AFTER UPDATE OF status ON "events"
  FOR EACH ROW EXECUTE FUNCTION app.audit_publish();

-- published_at is the database's to set.
REVOKE UPDATE (published_at) ON "events" FROM app_user;

-- ---------------------------------------------------------------------------
-- Who hosts it, for the public page
--
-- users and event_members are private to their own rows and the team. A
-- visitor gets names and roles only, never emails, and only for an event
-- they could open anyway: the host, then admins who have joined.
-- ---------------------------------------------------------------------------

CREATE FUNCTION app.public_hosts(target uuid)
  RETURNS TABLE (name text, role text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT h.name, h.role FROM (
      SELECT u.display_name AS name, 'host' AS role, 0 AS rank,
             e.created_at AS since
        FROM public.events e
        JOIN public.users u ON u.id = e.host_user_id
       WHERE e.id = target
      UNION ALL
      SELECT m.display_name, 'admin', 1, m.joined_at
        FROM public.event_members m
       WHERE m.event_id = target AND m.role = 'admin'
         AND m.user_id IS NOT NULL
    ) h
    WHERE app.can_see_event(target)
    ORDER BY h.rank, h.since, h.name
    LIMIT 6
  $$;

REVOKE ALL ON FUNCTION app.public_hosts(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.public_hosts(uuid) TO app_user;

-- ---------------------------------------------------------------------------
-- Registering yourself
--
-- The one way a guest takes a place on their own: source 'self', which the
-- registrations_insert policy does not allow, so nothing else can. The
-- server checks the answers against the form first (readSubmission in
-- packages/core); this checks everything that decides whether a place may be
-- taken at all, under the event's lock, so two requests can't both pass.
--
-- Place limits stay with app.check_place_limits(): a guest never manages
-- the event, so no guest gets past a limit. The email blocklist stays with
-- app.refuse_blocked_email(); phone numbers are checked here.
--
-- Returns the registration and its ticket code, for the server to email
-- the pass with (the page itself is never told the code). Outcomes:
--   registered   a new confirmed place; send the pass
--   waitlisted   on the ticket's waiting list
--   exists       this email already has a place or a spot on the list. The
--                page says the same as for a new one, so it can't be used to
--                find out who is going; send_pass says whether to email the
--                pass again (confirmed, not emailed in the last minute).
--
-- Refusals are SQLSTATE P0001 with one of these messages:
--   registration: unavailable    no such published event or ticket
--   registration: cancelled      the event was cancelled
--   registration: not open       before registration opens
--   registration: closed         after it closes, or the event has started
--   registration: paused         the organizer paused it
--   registration: ticket closed  that ticket was closed
--   registration: invite only    the ticket is by invitation
--   registration: paid           a paid ticket: checkout, not this
--   registration: no waitlist    asked for a waiting list the ticket hasn't
--   registration: bad input      a name, email or answer the server would
--                                never have sent
-- and, from the triggers, 'event full', 'ticket full', 'blocked contact'.
-- ---------------------------------------------------------------------------

CREATE FUNCTION app.register_self(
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
  opens timestamptz;
  closes timestamptz;
  held public.registrations%ROWTYPE;
  answer_count integer;
  valid_count integer;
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

  -- One registration at a time per event, from here to the commit: the
  -- duplicate check below and the place limits see each other's writes.
  SELECT * INTO ev FROM public.events e WHERE e.id = p_event FOR NO KEY UPDATE;
  IF NOT FOUND OR ev.status = 'draft' THEN
    RAISE EXCEPTION 'registration: unavailable' USING ERRCODE = 'P0001';
  END IF;
  IF ev.status = 'cancelled' THEN
    RAISE EXCEPTION 'registration: cancelled' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO tk FROM public.ticket_types t
   WHERE t.id = p_ticket AND t.event_id = p_event;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'registration: unavailable' USING ERRCODE = 'P0001';
  END IF;

  opens := coalesce(ev.registration_opens_at, ev.published_at);
  closes := coalesce(ev.registration_closes_at, ev.starts_at);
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
  IF tk.price_minor <> 0 THEN
    RAISE EXCEPTION 'registration: paid' USING ERRCODE = 'P0001';
  END IF;
  IF p_waitlist AND NOT tk.waitlist_enabled THEN
    RAISE EXCEPTION 'registration: no waitlist' USING ERRCODE = 'P0001';
  END IF;

  -- One place per email at an event, as the team adds them.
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

  -- Every answer is to a live question on this event's form, once each.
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

  -- Theirs only if the session's own account has this email.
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

REVOKE ALL ON FUNCTION app.register_self(uuid, uuid, text, text, jsonb, boolean)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.register_self(uuid, uuid, text, text, jsonb, boolean)
  TO app_user;

REVOKE ALL ON FUNCTION app.refuse_file_question_on_publish(),
  app.refuse_file_question_when_published(), app.stamp_publish(),
  app.audit_publish()
  FROM PUBLIC;
