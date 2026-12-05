-- Organizations host events. An event either belongs to its host alone
-- (organization_id empty: their Personal workspace) or to an organization.
--
-- Until organizations have teams, only an organization's owner creates its
-- events, so host_user_id stays the person accountable for the event (the
-- org's owner) and every rule that already reads it holds unchanged. An
-- event cannot move between workspaces: organization_id is set once, on
-- insert, and is not in the update grant.

-- AlterTable
ALTER TABLE "events" ADD COLUMN "organization_id" UUID;

-- CreateIndex
CREATE INDEX "events_organization_id_starts_at_idx" ON "events"("organization_id", "starts_at");

-- AddForeignKey
ALTER TABLE "events" ADD CONSTRAINT "events_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

GRANT INSERT (organization_id) ON "events" TO app_user;

-- Your own events, and an organization's only if you own it.
DROP POLICY events_insert ON "events";
CREATE POLICY events_insert ON "events"
  FOR INSERT TO app_user
  WITH CHECK (
    host_user_id = app.current_user_id()
    AND (
      organization_id IS NULL
      OR EXISTS (
        SELECT 1 FROM "organizations" o
        WHERE o.id = events.organization_id
          AND o.owner_user_id = app.current_user_id()
      )
    )
  );

-- Who hosts it, as its page and cards say: an organization's event is
-- hosted by the organization, not by the person who owns it.
CREATE OR REPLACE FUNCTION app.public_hosts(target uuid)
  RETURNS TABLE (name text, role text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT h.name, h.role FROM (
      SELECT coalesce(o.name, u.display_name) AS name, 'host' AS role,
             0 AS rank, e.created_at AS since
        FROM public.events e
        JOIN public.users u ON u.id = e.host_user_id
        LEFT JOIN public.organizations o ON o.id = e.organization_id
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

-- A copy stays in the original's workspace.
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
