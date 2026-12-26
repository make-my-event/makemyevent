-- Group Guests (scratch/group-guests-plan.md, step 1)
--
-- The team splits an event's guests into groups: tables, breakout groups,
-- hackathon pods. Guests are placed automatically and evenly:
--
--   events.groups_enabled  the switch; off keeps the groups as they are,
--                          places no one, and guests stop seeing theirs
--   events.group_mode      when a guest is placed: check_in (the default:
--                          only people who came, so no-shows leave no thin
--                          groups) or register (tables known in advance,
--                          shown on the ticket before the day)
--   event_groups           2 to 50 groups, by position; a name is optional
--                          ("Group 1", "Group 2" … when empty)
--   registrations.group_id     the guest's group
--   registrations.group_pinned moved by hand: placing and evening out leave
--                              them be (a pinned guest with no group was
--                              taken out on purpose)
--
-- A new guest goes to the group with the fewest members, ties at random.
-- A team booking stays together: its members join the group of the first
-- of them placed. Only the functions below write any of this (app_user can
-- read it, nothing more), and placing takes a per-event lock, so two
-- check-ins at once can't both fill the same "smallest" group.

-- ---------------------------------------------------------------------------
-- The setting and the groups
-- ---------------------------------------------------------------------------

ALTER TABLE public.events
  ADD COLUMN groups_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN group_mode text NOT NULL DEFAULT 'check_in';
ALTER TABLE public.events ADD CONSTRAINT events_group_mode
  CHECK (group_mode IN ('check_in', 'register'));

CREATE TABLE public.event_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL,
  "position" smallint NOT NULL,
  name text,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT event_groups_event_id_fkey
    FOREIGN KEY (event_id) REFERENCES public.events (id) ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT event_groups_position CHECK ("position" BETWEEN 0 AND 49),
  CONSTRAINT event_groups_name
    CHECK (name IS NULL OR (length(name) BETWEEN 1 AND 40 AND name = btrim(name)))
);
CREATE UNIQUE INDEX event_groups_event_id_position_key
  ON public.event_groups (event_id, "position");

ALTER TABLE public.event_groups ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.event_groups TO app_user;
CREATE POLICY event_groups_select ON public.event_groups
  FOR SELECT TO app_user
  USING (event_id = ANY ((SELECT app.team_events())::uuid[]));

ALTER TABLE public.registrations
  ADD COLUMN group_id uuid,
  ADD COLUMN group_pinned boolean NOT NULL DEFAULT false;
ALTER TABLE public.registrations ADD CONSTRAINT registrations_group_id_fkey
  FOREIGN KEY (group_id) REFERENCES public.event_groups (id) ON DELETE SET NULL ON UPDATE NO ACTION;
-- Only a confirmed place is in a group.
ALTER TABLE public.registrations ADD CONSTRAINT registrations_group
  CHECK ((group_id IS NULL AND NOT group_pinned) OR status = 'confirmed');
CREATE INDEX registrations_group_id_idx ON public.registrations (group_id);

-- Prisma names every column with a default on insert, so app_user may
-- insert them; the database sets them, whatever is sent: an event starts
-- with groups off, a guest in no group. Only the functions below change them.
GRANT INSERT (groups_enabled, group_mode) ON public.events TO app_user;
GRANT INSERT (group_pinned) ON public.registrations TO app_user;

CREATE FUNCTION app.events_groups_start_off() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  NEW.groups_enabled := false;
  NEW.group_mode := 'check_in';
  RETURN NEW;
END
$$;
CREATE TRIGGER events_groups_start_off
  BEFORE INSERT ON public.events
  FOR EACH ROW EXECUTE FUNCTION app.events_groups_start_off();

CREATE FUNCTION app.registrations_group_start_none() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  NEW.group_id := NULL;
  NEW.group_pinned := false;
  RETURN NEW;
END
$$;
CREATE TRIGGER registrations_group_start_none
  BEFORE INSERT ON public.registrations
  FOR EACH ROW EXECUTE FUNCTION app.registrations_group_start_none();

-- ---------------------------------------------------------------------------
-- Placing
-- ---------------------------------------------------------------------------

-- One placer at a time per event, until the transaction ends.
CREATE FUNCTION app.lock_event_groups(p_event uuid) RETURNS void
  LANGUAGE sql
  SET search_path = pg_catalog, public
  AS $$
    SELECT pg_advisory_xact_lock(hashtextextended('event_groups:' || p_event::text, 0));
  $$;

-- Whether the guest should be in a group now: a confirmed place and, when
-- placing at check-in, checked in at least once.
CREATE FUNCTION app.group_eligible(r public.registrations, p_mode text) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public
  AS $$
    SELECT r.status = 'confirmed'
       AND (p_mode = 'register'
            OR EXISTS (SELECT 1 FROM public.check_ins c WHERE c.registration_id = r.id));
  $$;

-- Places one guest, if groups are on and they should be in one and aren't
-- (and weren't moved by hand). The caller holds the event's group lock.
-- Returns their group.
CREATE FUNCTION app.place_in_group(p_registration uuid) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  r public.registrations%ROWTYPE;
  ev public.events%ROWTYPE;
  chosen uuid;
BEGIN
  SELECT * INTO r FROM public.registrations x WHERE x.id = p_registration FOR UPDATE;
  IF NOT FOUND OR r.group_id IS NOT NULL OR r.group_pinned THEN
    RETURN r.group_id;
  END IF;
  SELECT * INTO ev FROM public.events e WHERE e.id = r.event_id;
  IF NOT ev.groups_enabled OR NOT app.group_eligible(r, ev.group_mode) THEN
    RETURN NULL;
  END IF;

  -- A team: with whoever of them is in a group already.
  IF r.team_name IS NOT NULL AND r.booking_id IS NOT NULL THEN
    SELECT x.group_id INTO chosen FROM public.registrations x
     WHERE x.event_id = r.event_id AND x.booking_id = r.booking_id
       AND x.team_name IS NOT NULL AND x.group_id IS NOT NULL
     LIMIT 1;
  END IF;

  IF chosen IS NULL THEN
    SELECT g.id INTO chosen
      FROM public.event_groups g
      LEFT JOIN public.registrations x ON x.group_id = g.id
     WHERE g.event_id = r.event_id
     GROUP BY g.id
     ORDER BY count(x.id), random()
     LIMIT 1;
  END IF;
  IF chosen IS NULL THEN
    RETURN NULL;
  END IF;

  UPDATE public.registrations x SET group_id = chosen WHERE x.id = r.id;
  RETURN chosen;
END
$$;
REVOKE ALL ON FUNCTION app.place_in_group(uuid) FROM PUBLIC;

-- Places everyone who should be in a group and isn't, in random order (so
-- a fresh split is a random one). The caller holds the event's group lock.
CREATE FUNCTION app.place_waiting_guests(p_event uuid) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  ev public.events%ROWTYPE;
  pick record;
  placed integer := 0;
BEGIN
  SELECT * INTO ev FROM public.events e WHERE e.id = p_event;
  IF NOT ev.groups_enabled THEN
    RETURN 0;
  END IF;
  FOR pick IN
    SELECT x.id FROM public.registrations x
     WHERE x.event_id = p_event AND x.status = 'confirmed'
       AND x.group_id IS NULL AND NOT x.group_pinned
       AND app.group_eligible(x, ev.group_mode)
     ORDER BY random()
  LOOP
    IF app.place_in_group(pick.id) IS NOT NULL THEN
      placed := placed + 1;
    END IF;
  END LOOP;
  RETURN placed;
END
$$;
REVOKE ALL ON FUNCTION app.place_waiting_guests(uuid) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- When placing happens
-- ---------------------------------------------------------------------------

-- Checked in: placed, when placing at check-in.
CREATE FUNCTION app.group_on_check_in() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.events e
              WHERE e.id = NEW.event_id AND e.groups_enabled AND e.group_mode = 'check_in') THEN
    PERFORM app.lock_event_groups(NEW.event_id);
    PERFORM app.place_in_group(NEW.registration_id);
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER check_ins_group
  AFTER INSERT ON public.check_ins
  FOR EACH ROW EXECUTE FUNCTION app.group_on_check_in();

-- A check-in undone: out of their group again if it was their only one,
-- when placing at check-in, unless moved by hand.
CREATE FUNCTION app.group_on_check_in_undone() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.events e
              WHERE e.id = OLD.event_id AND e.group_mode = 'check_in')
     AND NOT EXISTS (SELECT 1 FROM public.check_ins c
                      WHERE c.registration_id = OLD.registration_id) THEN
    PERFORM app.lock_event_groups(OLD.event_id);
    UPDATE public.registrations x SET group_id = NULL
     WHERE x.id = OLD.registration_id AND x.group_id IS NOT NULL AND NOT x.group_pinned;
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER check_ins_group_undone
  AFTER DELETE ON public.check_ins
  FOR EACH ROW EXECUTE FUNCTION app.group_on_check_in_undone();

-- No longer a confirmed place (cancelled, transferred away, back to the
-- waiting list): out of their group, the hand move forgotten.
CREATE FUNCTION app.group_leave_on_status() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF NEW.status <> 'confirmed' THEN
    NEW.group_id := NULL;
    NEW.group_pinned := false;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER registrations_group_leave
  BEFORE UPDATE OF status ON public.registrations
  FOR EACH ROW EXECUTE FUNCTION app.group_leave_on_status();

-- A confirmed place (registered, accepted, restored): placed when placing
-- as guests register, or when placing at check-in and already checked in
-- (a cancelled place restored). app.place_in_group decides which.
CREATE FUNCTION app.group_on_confirmed() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.events e
              WHERE e.id = NEW.event_id AND e.groups_enabled) THEN
    PERFORM app.lock_event_groups(NEW.event_id);
    PERFORM app.place_in_group(NEW.id);
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER registrations_group_confirmed
  AFTER INSERT OR UPDATE OF status ON public.registrations
  FOR EACH ROW
  WHEN (NEW.status = 'confirmed')
  EXECUTE FUNCTION app.group_on_confirmed();

-- ---------------------------------------------------------------------------
-- The team's actions
-- ---------------------------------------------------------------------------

-- Set up groups: on or off, when to place, and the groups' names in order
-- (2 to 50; an empty name is "Group n"). Null names keep the groups as they
-- are (to switch on or off, or change when to place, alone). Removed groups'
-- guests are placed again; so, on switching on, is everyone waiting.
CREATE FUNCTION app.set_up_groups(
  p_event uuid,
  p_enabled boolean,
  p_mode text,
  p_names text[] DEFAULT NULL
)
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  ev public.events%ROWTYPE;
  n integer := cardinality(p_names);
  clean text[] := '{}';
  one text;
  i integer;
BEGIN
  IF NOT app.manages_event(p_event) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF p_enabled IS NULL OR p_mode IS NULL OR p_mode NOT IN ('check_in', 'register')
     OR (p_names IS NOT NULL AND (n NOT BETWEEN 2 AND 50 OR array_ndims(p_names) <> 1)) THEN
    RAISE EXCEPTION 'groups: bad input' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO ev FROM public.events e WHERE e.id = p_event FOR NO KEY UPDATE;
  IF ev.removed_at IS NOT NULL THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  PERFORM app.lock_event_groups(p_event);

  IF p_names IS NOT NULL THEN
    FOR i IN 1 .. n LOOP
      one := nullif(btrim(coalesce(p_names[i], '')), '');
      IF length(one) > 40 THEN
        RAISE EXCEPTION 'groups: bad input' USING ERRCODE = 'P0001';
      END IF;
      IF one IS NOT NULL AND lower(one) = ANY (SELECT lower(c) FROM unnest(clean) c) THEN
        RAISE EXCEPTION 'group name taken' USING ERRCODE = '23505',
          HINT = 'Two groups have the same name.';
      END IF;
      clean := clean || one;
    END LOOP;

    -- Groups past the new count go; their guests are placed again below.
    UPDATE public.registrations x SET group_id = NULL, group_pinned = false
      FROM public.event_groups g
     WHERE x.group_id = g.id AND g.event_id = p_event AND g."position" >= n;
    DELETE FROM public.event_groups g WHERE g.event_id = p_event AND g."position" >= n;
    INSERT INTO public.event_groups (event_id, "position", name)
    SELECT p_event, (s.i - 1)::smallint, clean[s.i]
      FROM generate_series(1, n) AS s(i)
    ON CONFLICT (event_id, "position") DO UPDATE SET name = EXCLUDED.name;
  ELSIF p_enabled AND NOT EXISTS (
    SELECT 1 FROM public.event_groups g WHERE g.event_id = p_event
  ) THEN
    RAISE EXCEPTION 'groups: bad input' USING ERRCODE = 'P0001';
  END IF;

  -- Now placing at check-in: guests not yet in leave their groups.
  IF p_mode = 'check_in' AND ev.group_mode <> 'check_in' THEN
    UPDATE public.registrations x SET group_id = NULL
     WHERE x.event_id = p_event AND x.group_id IS NOT NULL AND NOT x.group_pinned
       AND NOT EXISTS (SELECT 1 FROM public.check_ins c WHERE c.registration_id = x.id);
  END IF;

  UPDATE public.events e SET groups_enabled = p_enabled, group_mode = p_mode
   WHERE e.id = p_event;
  PERFORM app.place_waiting_guests(p_event);

  INSERT INTO public.audit_log (event_id, action, target_id, details)
  VALUES (p_event, 'groups.set_up', p_event::text,
    jsonb_build_object('enabled', p_enabled, 'mode', p_mode,
      'groups', (SELECT count(*) FROM public.event_groups g WHERE g.event_id = p_event)));
END
$$;
REVOKE ALL ON FUNCTION app.set_up_groups(uuid, boolean, text, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_up_groups(uuid, boolean, text, text[]) TO app_user;

-- Move one guest by hand: into a group (p_group), out of all groups
-- (p_group null), or back to being placed automatically (p_auto). A hand
-- move pins them: placing and evening out leave them be.
CREATE FUNCTION app.set_guest_group(
  p_registration uuid,
  p_group uuid,
  p_auto boolean DEFAULT false
)
  RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  r public.registrations%ROWTYPE;
  placed uuid;
BEGIN
  SELECT * INTO r FROM public.registrations x WHERE x.id = p_registration;
  IF NOT FOUND OR NOT app.manages_event(r.event_id) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF p_auto IS NULL OR (p_auto AND p_group IS NOT NULL) THEN
    RAISE EXCEPTION 'groups: bad input' USING ERRCODE = 'P0001';
  END IF;
  PERFORM app.lock_event_groups(r.event_id);
  SELECT * INTO r FROM public.registrations x WHERE x.id = p_registration FOR UPDATE;
  IF r.status <> 'confirmed' THEN
    RAISE EXCEPTION 'groups: not confirmed' USING ERRCODE = 'P0001';
  END IF;
  IF p_group IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.event_groups g WHERE g.id = p_group AND g.event_id = r.event_id
  ) THEN
    RAISE EXCEPTION 'groups: bad input' USING ERRCODE = 'P0001';
  END IF;

  IF p_auto THEN
    UPDATE public.registrations x SET group_id = NULL, group_pinned = false
     WHERE x.id = r.id;
    placed := app.place_in_group(r.id);
  ELSE
    UPDATE public.registrations x SET group_id = p_group, group_pinned = true
     WHERE x.id = r.id;
    placed := p_group;
  END IF;

  INSERT INTO public.audit_log (event_id, action, target_id, details)
  VALUES (r.event_id, 'guest.group_moved', r.id::text,
    jsonb_build_object('from', r.group_id, 'to', placed, 'auto', p_auto));
  RETURN placed;
END
$$;
REVOKE ALL ON FUNCTION app.set_guest_group(uuid, uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_guest_group(uuid, uuid, boolean) TO app_user;

-- Even out: places anyone waiting, then moves guests not moved by hand from
-- the biggest group to the smallest until no two differ by more than one,
-- or nothing more can move (a team moves whole, so may not fit). Returns
-- how many guests moved.
CREATE FUNCTION app.even_out_groups(p_event uuid) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  big record;
  small record;
  unit record;
  moved integer := 0;
  rounds integer := 0;
BEGIN
  IF NOT app.manages_event(p_event) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.events e WHERE e.id = p_event AND e.groups_enabled) THEN
    RAISE EXCEPTION 'groups: off' USING ERRCODE = 'P0001';
  END IF;
  PERFORM app.lock_event_groups(p_event);
  PERFORM app.place_waiting_guests(p_event);

  LOOP
    rounds := rounds + 1;
    EXIT WHEN rounds > 5000;
    SELECT g.id, count(x.id) AS size INTO big
      FROM public.event_groups g LEFT JOIN public.registrations x ON x.group_id = g.id
     WHERE g.event_id = p_event GROUP BY g.id ORDER BY count(x.id) DESC, random() LIMIT 1;
    SELECT g.id, count(x.id) AS size INTO small
      FROM public.event_groups g LEFT JOIN public.registrations x ON x.group_id = g.id
     WHERE g.event_id = p_event GROUP BY g.id ORDER BY count(x.id), random() LIMIT 1;
    EXIT WHEN big.size - small.size <= 1;

    -- A guest, or a whole team, small enough that moving it narrows the gap.
    SELECT u.key, u.size INTO unit FROM (
      SELECT CASE WHEN x.team_name IS NOT NULL AND x.booking_id IS NOT NULL
                  THEN x.booking_id ELSE x.id END AS key,
             count(*) AS size, bool_or(x.group_pinned) AS pinned
        FROM public.registrations x
       WHERE x.group_id = big.id
       GROUP BY 1
    ) u
     WHERE NOT u.pinned AND u.size < big.size - small.size
     ORDER BY u.size, random()
     LIMIT 1;
    EXIT WHEN unit.key IS NULL;

    UPDATE public.registrations x SET group_id = small.id
     WHERE x.group_id = big.id
       AND (x.id = unit.key OR (x.booking_id = unit.key AND x.team_name IS NOT NULL));
    moved := moved + unit.size;
  END LOOP;

  INSERT INTO public.audit_log (event_id, action, target_id, details)
  VALUES (p_event, 'groups.evened_out', p_event::text, jsonb_build_object('moved', moved));
  RETURN moved;
END
$$;
REVOKE ALL ON FUNCTION app.even_out_groups(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.even_out_groups(uuid) TO app_user;

-- Start over: every group emptied and every hand move forgotten, then
-- everyone who should be in a group placed again, at random.
CREATE FUNCTION app.start_groups_over(p_event uuid) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  placed integer;
BEGIN
  IF NOT app.manages_event(p_event) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.events e WHERE e.id = p_event AND e.groups_enabled) THEN
    RAISE EXCEPTION 'groups: off' USING ERRCODE = 'P0001';
  END IF;
  PERFORM app.lock_event_groups(p_event);
  UPDATE public.registrations x SET group_id = NULL, group_pinned = false
   WHERE x.event_id = p_event AND (x.group_id IS NOT NULL OR x.group_pinned);
  placed := app.place_waiting_guests(p_event);

  INSERT INTO public.audit_log (event_id, action, target_id, details)
  VALUES (p_event, 'groups.started_over', p_event::text, jsonb_build_object('placed', placed));
  RETURN placed;
END
$$;
REVOKE ALL ON FUNCTION app.start_groups_over(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.start_groups_over(uuid) TO app_user;

-- Helpers the functions above call; nothing for app_user to call.
REVOKE ALL ON FUNCTION app.lock_event_groups(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.group_eligible(public.registrations, text) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- Duplicating an event copies its groups (names and setting), not who is in
-- them. Redefined from 20270102090000_registration_approval with that block.
-- ---------------------------------------------------------------------------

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

  -- Groups: their names and setting, no guests in them.
  INSERT INTO public.event_groups (event_id, "position", name)
  SELECT copy_id, g."position", g.name
    FROM public.event_groups g WHERE g.event_id = source;
  UPDATE public.events SET groups_enabled = ev.groups_enabled, group_mode = ev.group_mode
   WHERE id = copy_id;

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


-- ---------------------------------------------------------------------------
-- The guest's own ticket page shows their group (app.ticket_view, as last
-- defined in 20261224090000_own_pass_designs, with 'group' added). Grants
-- stay as they were: CREATE OR REPLACE keeps them.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.ticket_view(target_registration uuid, target_event uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $$
    WITH printed AS (
      -- The form fields this ticket's design prints.
      SELECT DISTINCT (l -> 'source' ->> 'fieldId') AS field_id
      FROM public.registrations r
      JOIN public.ticket_designs d ON d.ticket_type_id = r.ticket_type_id
      CROSS JOIN LATERAL jsonb_array_elements(d.layers) l
      WHERE r.id = target_registration
        AND l -> 'source' ->> 'type' = 'question'
    )
    SELECT jsonb_build_object(
      'attendeeName', r.attendee_name,
      'ticketCode', r.ticket_code,
      'status', r.status,
      'ticketName', t.name,
      -- Group Guests: their group, while groups are on (named, or by number).
      'group', (
        SELECT coalesce(g.name, 'Group ' || (g.position + 1))
        FROM public.event_groups g
        WHERE g.id = r.group_id AND e.groups_enabled AND r.status = 'confirmed'
      ),
      'design', (
        SELECT jsonb_build_object('base', d.base, 'accent', d.accent, 'layers', d.layers,
          'image', d.image_path, 'tone', d.image_tone)
        FROM public.ticket_designs d WHERE d.ticket_type_id = t.id
      ),
      'event', jsonb_build_object(
        'title', e.title,
        'startsAt', e.starts_at,
        'endsAt', e.ends_at,
        'timeZone', e.time_zone,
        'format', e.format,
        'venueName', e.venue_name,
        'venueAddress', e.venue_address,
        'keyVersion', e.ticket_key_version
      ),
      'questions', (
        SELECT coalesce(jsonb_agg(jsonb_build_object(
          'id', f.id, 'kind', f.kind, 'core', f.core, 'label', f.label,
          'placeholder', f.placeholder, 'help', f.help,
          'required', f.required, 'settings', f.settings, 'showIf', f.show_if
        )), '[]'::jsonb)
        FROM public.form_fields f
        WHERE f.event_id = e.id AND f.id::text IN (SELECT field_id FROM printed)
      ),
      'answers', (
        SELECT coalesce(jsonb_object_agg(a.field_id, jsonb_build_object(
          'value', a.value, 'otherText', a.other_text
        )), '{}'::jsonb)
        FROM public.registration_answers a
        WHERE a.registration_id = r.id
          AND a.field_id::text IN (SELECT field_id FROM printed)
      )
    )
    FROM public.registrations r
    JOIN public.ticket_types t ON t.id = r.ticket_type_id AND t.event_id = r.event_id
    JOIN public.events e ON e.id = r.event_id
    WHERE r.id = target_registration AND r.event_id = target_event
  $$;
