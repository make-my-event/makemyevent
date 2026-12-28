-- ---------------------------------------------------------------------------
-- Goodies: things handed out on the event day
--
-- Organizers list items (a T-shirt, a kit, a lunch pass): how many each
-- guest gets (each_count), the stock in units (empty: unlimited), all
-- tickets or chosen ones, and "once each day" for an event with days. Door
-- staff pick an item on the scanner and scan: app.hand_out_goodie decides,
-- under a lock on the item, whether this guest gets it now.
--
-- A guest gets an item only once checked in (on an each-day item, checked
-- in today), only on a ticket it is for, only once (each day, for an
-- each-day item), and only while stock lasts. Two desks scanning one guest
-- at once get one "Give" and one "Already got it".
--
-- A hand-out is undone, never deleted: undone_at frees the place and the
-- units. Organizers undo any; the person who gave it, within two minutes.
-- An item that was ever handed out is retired, not deleted (the hand-outs
-- keep pointing at it).
-- ---------------------------------------------------------------------------

-- CreateTable
CREATE TABLE "event_goodies" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "event_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "each_count" SMALLINT NOT NULL DEFAULT 1,
    "stock" INTEGER,
    "each_day" BOOLEAN NOT NULL DEFAULT false,
    "all_tickets" BOOLEAN NOT NULL DEFAULT true,
    "position" INTEGER NOT NULL DEFAULT 0,
    "retired_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "event_goodies_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE "event_goodie_tickets" (
    "goodie_id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "ticket_type_id" UUID NOT NULL,
    CONSTRAINT "event_goodie_tickets_pkey" PRIMARY KEY ("goodie_id","ticket_type_id")
);
-- CreateTable
CREATE TABLE "goodie_handouts" (
    "id" BIGSERIAL NOT NULL,
    "goodie_id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "registration_id" UUID NOT NULL,
    "event_day_id" BIGINT,
    "units" SMALLINT NOT NULL,
    "given_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "given_by" UUID,
    "door_id" UUID,
    "undone_at" TIMESTAMPTZ,
    "undone_by" UUID,
    CONSTRAINT "goodie_handouts_pkey" PRIMARY KEY ("id")
);
-- CreateIndex
CREATE INDEX "event_goodies_event_id_position_idx" ON "event_goodies"("event_id", "position");
-- CreateIndex
CREATE UNIQUE INDEX "event_goodies_id_event_id_key" ON "event_goodies"("id", "event_id");
-- CreateIndex
CREATE INDEX "event_goodie_tickets_ticket_type_id_event_id_idx" ON "event_goodie_tickets"("ticket_type_id", "event_id");
-- CreateIndex
CREATE INDEX "event_goodie_tickets_goodie_id_event_id_idx" ON "event_goodie_tickets"("goodie_id", "event_id");
-- CreateIndex
CREATE INDEX "goodie_handouts_goodie_id_event_id_idx" ON "goodie_handouts"("goodie_id", "event_id");
-- CreateIndex
CREATE INDEX "goodie_handouts_registration_id_event_id_idx" ON "goodie_handouts"("registration_id", "event_id");
-- CreateIndex
CREATE INDEX "goodie_handouts_event_day_id_event_id_idx" ON "goodie_handouts"("event_day_id", "event_id");
-- CreateIndex
CREATE INDEX "goodie_handouts_door_id_idx" ON "goodie_handouts"("door_id");
-- CreateIndex
CREATE INDEX "goodie_handouts_given_by_idx" ON "goodie_handouts"("given_by");
-- CreateIndex
CREATE INDEX "goodie_handouts_undone_by_idx" ON "goodie_handouts"("undone_by");
-- AddForeignKey
ALTER TABLE "event_goodies" ADD CONSTRAINT "event_goodies_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "event_goodie_tickets" ADD CONSTRAINT "event_goodie_tickets_goodie_id_event_id_fkey" FOREIGN KEY ("goodie_id", "event_id") REFERENCES "event_goodies"("id", "event_id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "event_goodie_tickets" ADD CONSTRAINT "event_goodie_tickets_ticket_type_id_event_id_fkey" FOREIGN KEY ("ticket_type_id", "event_id") REFERENCES "ticket_types"("id", "event_id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "goodie_handouts" ADD CONSTRAINT "goodie_handouts_goodie_id_event_id_fkey" FOREIGN KEY ("goodie_id", "event_id") REFERENCES "event_goodies"("id", "event_id") ON DELETE NO ACTION ON UPDATE NO ACTION;
-- AddForeignKey
ALTER TABLE "goodie_handouts" ADD CONSTRAINT "goodie_handouts_registration_id_event_id_fkey" FOREIGN KEY ("registration_id", "event_id") REFERENCES "registrations"("id", "event_id") ON DELETE CASCADE ON UPDATE NO ACTION;
-- AddForeignKey
ALTER TABLE "goodie_handouts" ADD CONSTRAINT "goodie_handouts_event_day_id_event_id_fkey" FOREIGN KEY ("event_day_id", "event_id") REFERENCES "event_days"("id", "event_id") ON DELETE CASCADE ON UPDATE NO ACTION;
-- AddForeignKey
ALTER TABLE "goodie_handouts" ADD CONSTRAINT "goodie_handouts_door_id_fkey" FOREIGN KEY ("door_id") REFERENCES "event_doors"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
-- AddForeignKey
ALTER TABLE "goodie_handouts" ADD CONSTRAINT "goodie_handouts_given_by_fkey" FOREIGN KEY ("given_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
-- AddForeignKey
ALTER TABLE "goodie_handouts" ADD CONSTRAINT "goodie_handouts_undone_by_fkey" FOREIGN KEY ("undone_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- Names 1–40 characters, trimmed; 1–20 each; stock 1–100000 units.
ALTER TABLE "event_goodies"
  ADD CONSTRAINT "event_goodies_name" CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 40),
  ADD CONSTRAINT "event_goodies_each_count" CHECK (each_count BETWEEN 1 AND 20),
  ADD CONSTRAINT "event_goodies_stock" CHECK (stock IS NULL OR stock BETWEEN 1 AND 100000),
  ADD CONSTRAINT "event_goodies_position" CHECK (position >= 0);
ALTER TABLE "goodie_handouts"
  ADD CONSTRAINT "goodie_handouts_units" CHECK (units BETWEEN 1 AND 20),
  ADD CONSTRAINT "goodie_handouts_undone" CHECK (undone_by IS NULL OR undone_at IS NOT NULL);

-- One live hand-out per guest per item, per day for an each-day item.
CREATE UNIQUE INDEX "goodie_handouts_once" ON "goodie_handouts"
  ("goodie_id", "registration_id", (coalesce("event_day_id", 0)))
  WHERE undone_at IS NULL;

-- ---------------------------------------------------------------------------
-- Handing out
-- ---------------------------------------------------------------------------

-- The event day it is now on the event's own clock: null for an event
-- without days, and -1 when it has days but none is today.
CREATE FUNCTION app.goodie_today(p_event uuid) RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
  SELECT CASE
    WHEN NOT EXISTS (SELECT 1 FROM public.event_days d WHERE d.event_id = p_event) THEN NULL
    ELSE coalesce((
      SELECT d.id FROM public.event_days d JOIN public.events e ON e.id = d.event_id
       WHERE d.event_id = p_event
         AND d.day = (now() AT TIME ZONE coalesce(e.time_zone, 'UTC'))::date), -1)
  END
$$;
REVOKE ALL ON FUNCTION app.goodie_today(uuid) FROM PUBLIC;

-- Gives one guest one item, or says why not, as jsonb:
--   {"outcome": "given", "handout": id, "units": n, "left": n|null}
--   {"outcome": "already", "at": time, "by": name|null, "door": name|null}
--   {"outcome": "not_in" | "not_for_ticket" | "none_left" | "retired"
--               | "unknown" | "not_confirmed" | "not_running"}
-- Anyone on the team. The door is recorded as check-ins record it: an
-- assigned volunteer's own, otherwise the open door the scanner sent.
CREATE FUNCTION app.hand_out_goodie(p_goodie uuid, p_registration uuid, p_door uuid)
  RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  me uuid := app.current_user_id();
  g public.event_goodies%ROWTYPE;
  r public.registrations%ROWTYPE;
  today bigint;
  key_day bigint;
  door uuid;
  given integer;
  earlier record;
  made bigint;
BEGIN
  SELECT * INTO g FROM public.event_goodies x WHERE x.id = p_goodie FOR UPDATE;
  IF NOT FOUND OR me IS NULL OR NOT (g.event_id = ANY (app.team_events())) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF g.retired_at IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'retired');
  END IF;

  SELECT * INTO r FROM public.registrations x
   WHERE x.id = p_registration AND x.event_id = g.event_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'unknown');
  END IF;
  IF r.status <> 'confirmed' THEN
    RETURN jsonb_build_object('outcome', 'not_confirmed');
  END IF;
  IF NOT g.all_tickets AND NOT EXISTS (
    SELECT 1 FROM public.event_goodie_tickets t
     WHERE t.goodie_id = g.id AND t.ticket_type_id = r.ticket_type_id
  ) THEN
    RETURN jsonb_build_object('outcome', 'not_for_ticket');
  END IF;

  today := app.goodie_today(g.event_id);
  IF today = -1 THEN
    RETURN jsonb_build_object('outcome', 'not_running');
  END IF;
  key_day := CASE WHEN g.each_day THEN today END;

  -- Checked in: today for an each-day item, at all otherwise.
  IF NOT EXISTS (
    SELECT 1 FROM public.check_ins c
     WHERE c.registration_id = r.id
       AND (key_day IS NULL OR c.event_day_id = key_day)
  ) THEN
    RETURN jsonb_build_object('outcome', 'not_in');
  END IF;

  SELECT h.given_at, u.display_name AS by_name, d.name AS door_name INTO earlier
    FROM public.goodie_handouts h
    LEFT JOIN public.users u ON u.id = h.given_by
    LEFT JOIN public.event_doors d ON d.id = h.door_id
   WHERE h.goodie_id = g.id AND h.registration_id = r.id
     AND h.undone_at IS NULL
     AND coalesce(h.event_day_id, 0) = coalesce(key_day, 0);
  IF FOUND THEN
    RETURN jsonb_build_object('outcome', 'already', 'at', earlier.given_at,
      'by', earlier.by_name, 'door', earlier.door_name);
  END IF;

  SELECT coalesce(sum(h.units), 0) INTO given FROM public.goodie_handouts h
   WHERE h.goodie_id = g.id AND h.undone_at IS NULL;
  IF g.stock IS NOT NULL AND given + g.each_count > g.stock THEN
    RETURN jsonb_build_object('outcome', 'none_left');
  END IF;

  -- The door, as check-ins take it.
  IF (SELECT e.doors_enabled FROM public.events e WHERE e.id = g.event_id) THEN
    SELECT a.door_id INTO door
      FROM public.door_assignments a
      JOIN public.event_members m ON m.id = a.member_id
     WHERE m.event_id = g.event_id AND m.user_id = me AND m.role = 'volunteer';
    IF door IS NULL AND EXISTS (
      SELECT 1 FROM public.event_doors d
       WHERE d.id = p_door AND d.event_id = g.event_id AND d.retired_at IS NULL
    ) THEN
      door := p_door;
    END IF;
  END IF;

  INSERT INTO public.goodie_handouts (goodie_id, event_id, registration_id,
    event_day_id, units, given_by, door_id)
  VALUES (g.id, g.event_id, r.id, key_day, g.each_count, me, door)
  RETURNING id INTO made;

  RETURN jsonb_build_object('outcome', 'given', 'handout', made,
    'units', g.each_count,
    'left', CASE WHEN g.stock IS NULL THEN NULL
                 ELSE g.stock - given - g.each_count END);
END
$$;
REVOKE ALL ON FUNCTION app.hand_out_goodie(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.hand_out_goodie(uuid, uuid, uuid) TO app_user;

-- Takes a hand-out back: true if it was live. Those who manage the event
-- undo any; the person who gave it, within two minutes.
CREATE FUNCTION app.undo_goodie_handout(p_handout bigint) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  me uuid := app.current_user_id();
  h public.goodie_handouts%ROWTYPE;
BEGIN
  SELECT * INTO h FROM public.goodie_handouts x WHERE x.id = p_handout FOR UPDATE;
  IF NOT FOUND OR me IS NULL OR NOT (h.event_id = ANY (app.team_events())) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF NOT (app.manages_event(h.event_id)
          OR (h.given_by = me AND h.given_at > now() - interval '2 minutes')) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501',
      HINT = 'Only an organizer can take this back now.';
  END IF;
  IF h.undone_at IS NOT NULL THEN
    RETURN false;
  END IF;
  UPDATE public.goodie_handouts SET undone_at = now(), undone_by = me
   WHERE id = h.id;
  RETURN true;
END
$$;
REVOKE ALL ON FUNCTION app.undo_goodie_handout(bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.undo_goodie_handout(bigint) TO app_user;

-- ---------------------------------------------------------------------------
-- Who may do what
--
-- The whole team reads items and hand-outs (the scanner needs both); those
-- who manage the event add, change, retire and delete items. Nobody writes
-- hand-outs but the two functions above.
-- ---------------------------------------------------------------------------

ALTER TABLE "event_goodies" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "event_goodie_tickets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "goodie_handouts" ENABLE ROW LEVEL SECURITY;

GRANT SELECT, DELETE ON "event_goodies" TO app_user;
-- Prisma names every column with a default on insert.
GRANT INSERT (id, event_id, name, each_count, stock, each_day, all_tickets,
              position, retired_at, created_at)
  ON "event_goodies" TO app_user;
GRANT UPDATE (name, each_count, stock, each_day, all_tickets, position, retired_at)
  ON "event_goodies" TO app_user;

CREATE POLICY event_goodies_select ON "event_goodies" FOR SELECT TO app_user
  USING (event_id = ANY ((SELECT app.team_events())::uuid[]));
CREATE POLICY event_goodies_insert ON "event_goodies" FOR INSERT TO app_user
  WITH CHECK (event_id = ANY ((SELECT app.managed_events())::uuid[]));
CREATE POLICY event_goodies_update ON "event_goodies" FOR UPDATE TO app_user
  USING (event_id = ANY ((SELECT app.managed_events())::uuid[]))
  WITH CHECK (event_id = ANY ((SELECT app.managed_events())::uuid[]));
CREATE POLICY event_goodies_delete ON "event_goodies" FOR DELETE TO app_user
  USING (event_id = ANY ((SELECT app.managed_events())::uuid[]));

GRANT SELECT, DELETE, INSERT (goodie_id, event_id, ticket_type_id)
  ON "event_goodie_tickets" TO app_user;
CREATE POLICY event_goodie_tickets_select ON "event_goodie_tickets" FOR SELECT TO app_user
  USING (event_id = ANY ((SELECT app.team_events())::uuid[]));
CREATE POLICY event_goodie_tickets_insert ON "event_goodie_tickets" FOR INSERT TO app_user
  WITH CHECK (event_id = ANY ((SELECT app.managed_events())::uuid[]));
CREATE POLICY event_goodie_tickets_delete ON "event_goodie_tickets" FOR DELETE TO app_user
  USING (event_id = ANY ((SELECT app.managed_events())::uuid[]));

GRANT SELECT ON "goodie_handouts" TO app_user;
CREATE POLICY goodie_handouts_select ON "goodie_handouts" FOR SELECT TO app_user
  USING (event_id = ANY ((SELECT app.team_events())::uuid[]));

-- Supabase's API roles get nothing, as with every other table: service_role
-- too (20261125120000_close_api_access), whatever the defaults say.
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.event_goodies, public.event_goodie_tickets, public.goodie_handouts FROM %I', r);
      EXECUTE format('REVOKE ALL ON SEQUENCE public.goodie_handouts_id_seq FROM %I', r);
    END IF;
  END LOOP;
END
$$;

-- A duplicated event keeps its goodies (not who got them).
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

  -- Goodies still in use, with their tickets; nothing handed out yet.
  FOR pair IN
    SELECT g.id AS old_id, gen_random_uuid() AS new_id
      FROM public.event_goodies g
     WHERE g.event_id = source AND g.retired_at IS NULL
  LOOP
    INSERT INTO public.event_goodies (id, event_id, name, each_count, stock,
      each_day, all_tickets, position)
    SELECT pair.new_id, copy_id, g.name, g.each_count, g.stock, g.each_day,
      g.all_tickets, g.position
      FROM public.event_goodies g WHERE g.id = pair.old_id;
    INSERT INTO public.event_goodie_tickets (goodie_id, event_id, ticket_type_id)
    SELECT pair.new_id, copy_id, (ids ->> t.ticket_type_id::text)::uuid
      FROM public.event_goodie_tickets t
     WHERE t.goodie_id = pair.old_id AND ids ? t.ticket_type_id::text;
  END LOOP;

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
