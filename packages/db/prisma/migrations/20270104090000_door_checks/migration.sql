-- Door checks: up to three form questions whose answers door staff see when
-- they scan a guest, and "Ask before letting in", which holds every valid
-- scan until staff let the guest in. Only app.set_door_checks changes them.

-- 1 to 3: the question's place on the scanner. Empty: not shown.
ALTER TABLE public.form_fields ADD COLUMN door_check smallint;
ALTER TABLE public.form_fields ADD CONSTRAINT form_fields_door_check
  CHECK (door_check IS NULL OR (door_check BETWEEN 1 AND 3 AND core IS NULL AND archived_at IS NULL));
ALTER TABLE public.form_fields ADD CONSTRAINT form_fields_event_id_door_check_key
  UNIQUE (event_id, door_check);

ALTER TABLE public.events ADD COLUMN door_confirm boolean NOT NULL DEFAULT false;

-- Prisma names every column with a default on insert, so app_user may
-- insert it; the database sets it, whatever is sent.
GRANT INSERT (door_confirm) ON public.events TO app_user;

CREATE FUNCTION app.events_door_confirm_start_off() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  NEW.door_confirm := false;
  RETURN NEW;
END
$$;
CREATE TRIGGER events_door_confirm_start_off
  BEFORE INSERT ON public.events
  FOR EACH ROW EXECUTE FUNCTION app.events_door_confirm_start_off();

-- The kinds whose answers may show at the door. Never email, phone, a file,
-- consent or a heading: the queue can see the scanner.
CREATE FUNCTION app.door_check_kind(p_kind text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, public
  AS $$
  SELECT p_kind IN ('short_text', 'long_text', 'number', 'select', 'radio',
                    'checkboxes', 'yes_no', 'date')
$$;
REVOKE ALL ON FUNCTION app.door_check_kind(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.door_check_kind(text) TO app_user;

-- A question archived, or turned into a kind that may not show, leaves the
-- door at once.
CREATE FUNCTION app.form_fields_door_check_leave() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF NEW.door_check IS NOT NULL
     AND (NEW.archived_at IS NOT NULL OR NOT app.door_check_kind(NEW.kind)) THEN
    NEW.door_check := NULL;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER form_fields_door_check_leave
  BEFORE UPDATE OF kind, archived_at ON public.form_fields
  FOR EACH ROW EXECUTE FUNCTION app.form_fields_door_check_leave();

CREATE FUNCTION app.set_door_checks(p_event uuid, p_fields uuid[], p_confirm boolean)
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  ev public.events%ROWTYPE;
  n integer := coalesce(cardinality(p_fields), 0);
BEGIN
  IF NOT app.manages_event(p_event) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO ev FROM public.events e WHERE e.id = p_event FOR NO KEY UPDATE;
  IF NOT FOUND OR ev.removed_at IS NOT NULL THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF p_fields IS NULL OR p_confirm IS NULL OR n > 3
     OR (n > 0 AND array_ndims(p_fields) <> 1)
     OR array_position(p_fields, NULL) IS NOT NULL
     OR (SELECT count(DISTINCT x) FROM unnest(p_fields) x) <> n
     OR (SELECT count(*) FROM public.form_fields f
          WHERE f.id = ANY (p_fields) AND f.event_id = p_event AND f.core IS NULL
            AND f.archived_at IS NULL AND app.door_check_kind(f.kind)) <> n THEN
    RAISE EXCEPTION 'door checks: bad input' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.form_fields f SET door_check = NULL
   WHERE f.event_id = p_event AND f.door_check IS NOT NULL;
  UPDATE public.form_fields f SET door_check = c.place
    FROM unnest(p_fields) WITH ORDINALITY AS c(id, place)
   WHERE f.id = c.id;
  UPDATE public.events e SET door_confirm = p_confirm WHERE e.id = p_event;

  INSERT INTO public.audit_log (event_id, action, target_id, details)
  VALUES (p_event, 'door_checks.set', p_event::text,
    jsonb_build_object('fields', to_jsonb(p_fields), 'confirm', p_confirm));
END
$$;
REVOKE ALL ON FUNCTION app.set_door_checks(uuid, uuid[], boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_door_checks(uuid, uuid[], boolean) TO app_user;

-- Supabase's API roles get nothing from the groups table either, as with
-- every other table (20270103090000 left its default grants in place).
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.event_groups FROM %I', r);
    END IF;
  END LOOP;
END
$$;

-- Trigger functions are nobody's to call (a trigger fires without this).
-- The group ones from 20270103090000 too.
REVOKE ALL ON FUNCTION app.events_door_confirm_start_off() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.form_fields_door_check_leave() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.events_groups_start_off() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.registrations_group_start_none() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.group_on_check_in() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.group_on_check_in_undone() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.group_leave_on_status() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.group_on_confirmed() FROM PUBLIC;

-- A duplicated event keeps its door checks.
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
        help, required, position, settings, show_if, door_check)
      SELECT pair.new_id, copy_id, f.kind, f.label, f.placeholder, f.help,
        f.required, f.position, f.settings, f.show_if, f.door_check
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

  -- Door checks: the same questions on the scanner, the same switch.
  UPDATE public.events SET door_confirm = ev.door_confirm WHERE id = copy_id;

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
