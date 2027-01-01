-- Sub-events: a main event (a fest) lists up to 30 events of its own. Each
-- sub-event is a whole event (page, tickets, form, guests, money), linked to
-- its main event by parent_id. Guests register for each one separately.
--
-- Rules:
--  - One level: a sub-event has no sub-events, and a main event is no one's
--    sub-event.
--  - Same owner: a sub-event belongs to its main event's organization, or,
--    with none, to its host.
--  - At most 30 sub-events per main event.
--  - The main event's team manages its sub-events, with the same role; a
--    sub-event may add people of its own, who see only it.
--  - A sub-event is public only while its main event is; until then it takes
--    no registrations, whatever its own status.
--  - A main event with sub-events can't be deleted or removed.
-- Sub-events are made, moved in and moved out only through the functions
-- below: app_user can't write parent_id.

ALTER TABLE "events" ADD COLUMN "parent_id" UUID;

ALTER TABLE "events" ADD CONSTRAINT "events_parent_id_fkey"
  FOREIGN KEY ("parent_id") REFERENCES "events"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

-- A main event's sub-events, in time order.
CREATE INDEX "events_parent_id_starts_at_idx" ON "events"("parent_id", "starts_at");

GRANT SELECT (parent_id) ON public.events TO app_user;

-- ---------------------------------------------------------------------------
-- The rules, on every write that could break them
-- ---------------------------------------------------------------------------

CREATE FUNCTION app.sub_event_cap() RETURNS integer
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  SET search_path = pg_catalog
  AS $$ SELECT 30 $$;

CREATE FUNCTION app.sub_event_rules() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  p public.events;
  joining boolean;
BEGIN
  IF NEW.parent_id IS NOT NULL THEN
    joining := TG_OP = 'INSERT' OR OLD.parent_id IS DISTINCT FROM NEW.parent_id;
    IF NEW.parent_id = NEW.id THEN
      RAISE EXCEPTION 'sub-event: itself' USING ERRCODE = 'P0001';
    END IF;
    -- Locked, so two sub-events added at once can't both slip under the cap.
    SELECT * INTO p FROM public.events e WHERE e.id = NEW.parent_id FOR NO KEY UPDATE;
    IF p.parent_id IS NOT NULL THEN
      RAISE EXCEPTION 'sub-event: one level' USING ERRCODE = 'P0001';
    END IF;
    IF EXISTS (SELECT 1 FROM public.events c WHERE c.parent_id = NEW.id) THEN
      RAISE EXCEPTION 'sub-event: has sub-events' USING ERRCODE = 'P0001';
    END IF;
    IF p.organization_id IS DISTINCT FROM NEW.organization_id
       OR (p.organization_id IS NULL AND p.host_user_id IS DISTINCT FROM NEW.host_user_id) THEN
      RAISE EXCEPTION 'sub-event: other owner' USING ERRCODE = 'P0001';
    END IF;
    IF joining THEN
      IF p.removed_at IS NOT NULL OR p.status IN ('cancelled', 'completed') THEN
        RAISE EXCEPTION 'sub-event: main event closed' USING ERRCODE = 'P0001';
      END IF;
      IF NEW.removed_at IS NOT NULL THEN
        RAISE EXCEPTION 'sub-event: removed' USING ERRCODE = 'P0001';
      END IF;
      IF (SELECT count(*) FROM public.events c
           WHERE c.parent_id = NEW.parent_id AND c.id <> NEW.id) >= app.sub_event_cap() THEN
        RAISE EXCEPTION 'sub-event: limit' USING ERRCODE = 'P0001';
      END IF;
    END IF;
  END IF;

  -- A main event's owner can't change away from its sub-events'.
  IF TG_OP = 'UPDATE'
     AND (OLD.organization_id IS DISTINCT FROM NEW.organization_id
          OR OLD.host_user_id IS DISTINCT FROM NEW.host_user_id)
     AND EXISTS (
       SELECT 1 FROM public.events c
        WHERE c.parent_id = NEW.id
          AND (c.organization_id IS DISTINCT FROM NEW.organization_id
               OR (NEW.organization_id IS NULL AND c.host_user_id IS DISTINCT FROM NEW.host_user_id))) THEN
    RAISE EXCEPTION 'sub-event: other owner' USING ERRCODE = 'P0001';
  END IF;

  -- Nor can a main event be removed while it has sub-events.
  IF TG_OP = 'UPDATE' AND OLD.removed_at IS NULL AND NEW.removed_at IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.events c
                  WHERE c.parent_id = NEW.id AND c.removed_at IS NULL) THEN
    RAISE EXCEPTION 'sub-event: main event has sub-events' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER events_sub_event_rules
  BEFORE INSERT OR UPDATE OF parent_id, organization_id, host_user_id, removed_at
  ON public.events
  FOR EACH ROW EXECUTE FUNCTION app.sub_event_rules();

-- Deleting a main event: said in words before the foreign key says it.
CREATE FUNCTION app.sub_event_delete() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.events c WHERE c.parent_id = OLD.id) THEN
    RAISE EXCEPTION 'sub-event: main event has sub-events' USING ERRCODE = 'P0001';
  END IF;
  RETURN OLD;
END
$$;

CREATE TRIGGER events_sub_event_delete
  BEFORE DELETE ON public.events
  FOR EACH ROW EXECUTE FUNCTION app.sub_event_delete();

REVOKE ALL ON FUNCTION app.sub_event_cap(), app.sub_event_rules(),
  app.sub_event_delete() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.sub_event_cap() TO app_user;

-- ---------------------------------------------------------------------------
-- Visibility: a sub-event is public only while its main event is
-- ---------------------------------------------------------------------------

-- The main event's status as anyone sees it: null when it is removed or
-- missing. Definer, so a policy on events can ask without reading events
-- through its own policy.
CREATE FUNCTION app.main_event_status(target uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT e.status FROM public.events e
     WHERE e.id = target AND e.removed_at IS NULL
  $$;

REVOKE ALL ON FUNCTION app.main_event_status(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.main_event_status(uuid) TO app_user;

ALTER POLICY events_select ON "events"
  USING (
    removed_at IS NULL AND (
      (status <> 'draft'
        AND (parent_id IS NULL OR coalesce(app.main_event_status(parent_id), 'draft') <> 'draft'))
      OR (host_user_id = app.current_user_id()
          AND (app.has_two_step() OR app.nobody_in(id)))
      OR app.on_team(id)
    )
  );

-- What every public table reads through (tickets, questions, links …).
CREATE OR REPLACE FUNCTION app.can_see_event(target uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM public.events e
      WHERE e.id = target AND e.status <> 'draft'
        AND (e.parent_id IS NULL
             OR coalesce(app.main_event_status(e.parent_id), 'draft') <> 'draft')
    ) OR app.on_team(target)
  $$;

-- Registration: as before, plus a sub-event takes none while its main event
-- is hidden, and none once its main event is cancelled.
CREATE OR REPLACE FUNCTION app.registration_gate(ev events, tk ticket_types, invited boolean DEFAULT false)
  RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  opens timestamptz := coalesce(ev.registration_opens_at, ev.published_at);
  closes timestamptz := coalesce(ev.registration_closes_at, ev.starts_at);
  main text;
BEGIN
  IF ev.parent_id IS NOT NULL THEN
    main := app.main_event_status(ev.parent_id);
    IF main IS NULL OR main = 'draft' THEN
      RAISE EXCEPTION 'registration: unavailable' USING ERRCODE = 'P0001';
    END IF;
    IF main = 'cancelled' THEN
      RAISE EXCEPTION 'registration: cancelled' USING ERRCODE = 'P0001';
    END IF;
  END IF;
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

-- ---------------------------------------------------------------------------
-- The team: the main event's team manages its sub-events
-- ---------------------------------------------------------------------------

-- A person's own role on one event: its host, or their row on its team.
-- Not the organization's (team_role adds that), and no second-step check.
CREATE FUNCTION app.own_event_role(target uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT CASE
      WHEN e.host_user_id = app.current_user_id() THEN 'owner'
      ELSE (
        SELECT m.role FROM public.event_members m
        WHERE m.event_id = e.id AND m.user_id = app.current_user_id()
      )
    END
    FROM public.events e
    WHERE e.id = target
  $$;

REVOKE ALL ON FUNCTION app.own_event_role(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.own_event_role(uuid) TO app_user;

-- The event's role for this person: the highest of their own on it, their
-- own on its main event, and their organization's.
CREATE OR REPLACE FUNCTION app.team_role(target uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT r.role FROM (
      SELECT (
        SELECT x.role FROM unnest(ARRAY[
          app.own_event_role(e.id),
          CASE WHEN e.parent_id IS NULL THEN NULL
            ELSE app.own_event_role(e.parent_id) END,
          CASE WHEN e.organization_id IS NULL THEN NULL
            ELSE app.org_role(e.organization_id) END
        ]) AS x(role)
        WHERE x.role IS NOT NULL
        ORDER BY app.role_rank(x.role) DESC
        LIMIT 1
      ) AS role
      FROM public.events e
      WHERE e.id = target
    ) r
    WHERE r.role = 'volunteer' OR app.has_two_step()
      OR (r.role = 'owner' AND app.is_private_draft(target))
  $$;

-- The events this person is on the team of (for the policies on guests),
-- and their sub-events.
CREATE OR REPLACE FUNCTION app.team_events() RETURNS uuid[]
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    WITH mine AS (
      SELECT e.id FROM public.events e
        WHERE e.host_user_id = app.current_user_id()
          AND (app.has_two_step() OR app.is_private_draft(e.id))
      UNION
      SELECT m.event_id FROM public.event_members m
        WHERE m.user_id = app.current_user_id()
          AND (m.role = 'volunteer' OR app.has_two_step())
      UNION
      SELECT e.id FROM public.events e
        JOIN public.organizations o ON o.id = e.organization_id
        WHERE o.owner_user_id = app.current_user_id()
          AND (app.has_two_step() OR app.is_private_draft(e.id))
      UNION
      SELECT e.id FROM public.events e
        JOIN public.organization_members om
          ON om.organization_id = e.organization_id
        WHERE om.user_id = app.current_user_id()
          AND (om.role = 'volunteer' OR app.has_two_step())
    )
    SELECT coalesce(array_agg(id), '{}') FROM (
      SELECT id FROM mine
      UNION
      SELECT c.id FROM public.events c JOIN mine ON c.parent_id = mine.id
    ) every
  $$;

CREATE OR REPLACE FUNCTION app.managed_events() RETURNS uuid[]
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    WITH mine AS (
      SELECT e.id FROM public.events e
        WHERE e.host_user_id = app.current_user_id()
          AND (app.has_two_step() OR app.is_private_draft(e.id))
      UNION
      SELECT m.event_id FROM public.event_members m
        WHERE m.user_id = app.current_user_id()
          AND m.role IN ('admin', 'organizer') AND app.has_two_step()
      UNION
      SELECT e.id FROM public.events e
        JOIN public.organizations o ON o.id = e.organization_id
        WHERE o.owner_user_id = app.current_user_id()
          AND (app.has_two_step() OR app.is_private_draft(e.id))
      UNION
      SELECT e.id FROM public.events e
        JOIN public.organization_members om
          ON om.organization_id = e.organization_id
        WHERE om.user_id = app.current_user_id()
          AND om.role IN ('admin', 'organizer') AND app.has_two_step()
    )
    SELECT coalesce(array_agg(id), '{}') FROM (
      SELECT id FROM mine
      UNION
      SELECT c.id FROM public.events c JOIN mine ON c.parent_id = mine.id
    ) every
  $$;

-- ---------------------------------------------------------------------------
-- Making, moving in and moving out
-- ---------------------------------------------------------------------------

-- A new sub-event, as a draft, with what it shares with its main event: the
-- organization, format, address, online link, time zone and currency, and
-- the form's questions. Its own name, time, room and tickets are set after.
-- Null when the address is taken: the caller tries the next one.
CREATE FUNCTION app.create_sub_event(main uuid, new_slug text, new_title text)
  RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  me uuid := app.current_user_id();
  p public.events;
  made uuid := gen_random_uuid();
  pair record;
BEGIN
  SELECT * INTO p FROM public.events e WHERE e.id = main;
  IF NOT FOUND OR p.removed_at IS NOT NULL OR me IS NULL
     OR NOT app.manages_event(main) THEN
    RAISE EXCEPTION 'sub-event: not yours' USING ERRCODE = 'P0001';
  END IF;

  BEGIN
    INSERT INTO public.events (id, host_user_id, organization_id, parent_id,
      slug, title, format, venue_address, venue_city, venue_lat, venue_lng,
      online_url, time_zone, currency, status, listed)
    -- An organization's sub-event is hosted by whoever makes it, as any of
    -- its events; a personal event's stays with its host.
    VALUES (made, CASE WHEN p.organization_id IS NULL THEN p.host_user_id ELSE me END,
      p.organization_id, main, new_slug, new_title, p.format,
      p.venue_address, p.venue_city, p.venue_lat, p.venue_lng, p.online_url,
      p.time_zone, p.currency, 'draft', false);
  EXCEPTION WHEN unique_violation THEN
    RETURN NULL;
  END;

  -- The form, as app.duplicate_event copies it. The new event already has
  -- name and email (app.start_form); they take the main event's wording and
  -- place. Everything else is the main event's live questions.
  DELETE FROM public.form_fields f WHERE f.event_id = made AND f.core IS NULL;
  FOR pair IN
    SELECT f.id AS old_id, coalesce(n.id, gen_random_uuid()) AS new_id,
           n.id IS NOT NULL AS core
      FROM public.form_fields f
      LEFT JOIN public.form_fields n
        ON n.event_id = made AND n.core = f.core
     WHERE f.event_id = main AND f.archived_at IS NULL
  LOOP
    IF pair.core THEN
      UPDATE public.form_fields n
         SET label = f.label, placeholder = f.placeholder, help = f.help,
             position = f.position, settings = f.settings
        FROM public.form_fields f
       WHERE n.id = pair.new_id AND f.id = pair.old_id;
    ELSE
      INSERT INTO public.form_fields (id, event_id, kind, label, placeholder,
        help, required, position, settings, show_if, door_check)
      SELECT pair.new_id, made, f.kind, f.label, f.placeholder, f.help,
        f.required, f.position, f.settings, f.show_if, f.door_check
        FROM public.form_fields f WHERE f.id = pair.old_id;
    END IF;
  END LOOP;
  INSERT INTO public.audit_log (event_id, actor_id, action, target_id, details)
    VALUES (main, me, 'sub_event.create', made::text,
            jsonb_build_object('title', new_title));
  RETURN made;
END
$$;

-- Moving an event in hands its guests to the main event's team, so it needs
-- owner or admin on both.
CREATE FUNCTION app.move_sub_event_in(main uuid, target uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  ev public.events;
BEGIN
  IF coalesce(app.team_role(main), '') NOT IN ('owner', 'admin')
     OR coalesce(app.team_role(target), '') NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'sub-event: not yours' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO ev FROM public.events e WHERE e.id = target FOR UPDATE;
  IF ev.parent_id IS NOT NULL THEN
    RAISE EXCEPTION 'sub-event: already in one' USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.events SET parent_id = main WHERE id = target;
  INSERT INTO public.audit_log (event_id, actor_id, action, target_id, details)
    VALUES (main, app.current_user_id(), 'sub_event.move_in', target::text,
            jsonb_build_object('title', ev.title)),
           (target, app.current_user_id(), 'sub_event.move_in', main::text, '{}');
END
$$;

-- Moving out: the main event's owner or admin, or the sub-event's own host.
-- The main event's team loses it.
CREATE FUNCTION app.move_sub_event_out(target uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  ev public.events;
BEGIN
  SELECT * INTO ev FROM public.events e WHERE e.id = target FOR UPDATE;
  IF NOT FOUND OR ev.parent_id IS NULL THEN
    RAISE EXCEPTION 'sub-event: not in one' USING ERRCODE = 'P0001';
  END IF;
  IF NOT (
       coalesce(app.team_role(ev.parent_id), '') IN ('owner', 'admin')
       OR (ev.host_user_id = app.current_user_id()
           AND (app.has_two_step() OR app.is_private_draft(target)))) THEN
    RAISE EXCEPTION 'sub-event: not yours' USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.events SET parent_id = NULL WHERE id = target;
  INSERT INTO public.audit_log (event_id, actor_id, action, target_id, details)
    VALUES (ev.parent_id, app.current_user_id(), 'sub_event.move_out', target::text,
            jsonb_build_object('title', ev.title)),
           (target, app.current_user_id(), 'sub_event.move_out', ev.parent_id::text, '{}');
END
$$;

REVOKE ALL ON FUNCTION app.create_sub_event(uuid, text, text),
  app.move_sub_event_in(uuid, uuid), app.move_sub_event_out(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.create_sub_event(uuid, text, text),
  app.move_sub_event_in(uuid, uuid), app.move_sub_event_out(uuid) TO app_user;
