-- An organizer's own pass artwork: a picture they upload instead of one of
-- the drawn designs, with the guest's details and the entry code placed on
-- it as on any other.
--
-- The picture is decoded and re-encoded by the server (apps/web
-- lib/images.ts) and stored in the event's own folder of the media bucket,
-- under a fresh random name. The row names it; the check below takes only a
-- name in this event's folder, so no design can point at another event's
-- files or anywhere else. The organizer says whether the picture is light
-- or dark, which picks the text colours: nothing can tell that reliably
-- from the pixels.

ALTER TABLE "ticket_designs"
  ADD COLUMN "image_path" TEXT,
  ADD COLUMN "image_tone" TEXT;

ALTER TABLE "ticket_designs"
  DROP CONSTRAINT "ticket_designs_base_known",
  ADD CONSTRAINT "ticket_designs_base_known" CHECK (base IN (
    'own',
    'classic', 'bauhaus-sun', 'midnight-orbital', 'editorial-waves',
    'prism-facets', 'cobalt-blueprint', 'botanical-sage', 'retro-sunburst',
    'synthwave-horizon', 'mediterranean-arch', 'aurora-ribbon',
    'art-deco-gala', 'swiss-grid', 'seigaiha-wave', 'liquid-pastel',
    'isometric-cubes', 'halftone-pop', 'celestial-map', 'soundwave-pulse',
    'terrazzo-stone', 'monolith-steps')),
  -- Own artwork has a picture and a tone; a drawn design has neither.
  ADD CONSTRAINT "ticket_designs_own_image" CHECK (
    (base = 'own') = (image_path IS NOT NULL)
    AND (image_path IS NULL) = (image_tone IS NULL)),
  ADD CONSTRAINT "ticket_designs_image_tone_known" CHECK (
    image_tone IS NULL OR image_tone IN ('light', 'dark')),
  -- Only a file in this event's own folder, named as the server names it.
  ADD CONSTRAINT "ticket_designs_image_path_own" CHECK (
    image_path IS NULL OR image_path ~ ('^events/' || event_id::text
      || '/pass-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.webp$'));

GRANT INSERT (image_path, image_tone) ON "ticket_designs" TO app_user;
GRANT UPDATE (image_path, image_tone) ON "ticket_designs" TO app_user;

-- A guest's ticket page draws the picture too.
CREATE OR REPLACE FUNCTION app.ticket_view(target_registration uuid, target_event uuid)
  RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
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

-- A copied event keeps its own artwork, renamed into the copy's folder.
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
$$;
