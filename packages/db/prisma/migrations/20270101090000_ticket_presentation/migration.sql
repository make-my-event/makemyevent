-- ---------------------------------------------------------------------------
-- How a ticket is presented (scratch/ticket-presentation-plan.md)
--
-- ticket_types
--   label                 a short tag beside the name, such as "Early Bird ·
--                         Ends 26 Dec" (MakeMyPass's ticket label)
--   label_tone            its dot: one of the five data colours, 1 to 5
--                         (design-spec.md, series-1 … series-5), or none
--   category              the heading it is listed under on the event page
--   regular_price_minor   the price before the offer, shown crossed out
--                         beside the selling price, in the event's currency
--   show_after_ticket_id  listed only once that ticket is sold out or
--                         closed (Tito's releases)
--   show_if_field_id      listed only for a guest whose answer to this
--   show_if_op            choice question is any of / none of the chosen
--   show_if_values        option ids ("yes" or "no" for a yes/no question)
--
-- The page only shows and hides: registering checks both rules again, on
-- the server (a later step). Here the database keeps the rules sound:
--   * the ticket a release waits for is another ticket of the same event,
--     and releases never wait on each other in a ring;
--   * every answer rule on an event asks the same question, since that one
--     question is asked above the ticket list;
--   * that question is one of the event's own, on the form, a choice or
--     yes/no question, asked of everyone (no "Show if" of its own), and the
--     values are its options. While a ticket asks it, it can't be taken off
--     the form, change kind, gain a "Show if" or lose an option in use.
-- ---------------------------------------------------------------------------

ALTER TABLE "ticket_types"
  ADD COLUMN "label" text,
  ADD COLUMN "label_tone" smallint,
  ADD COLUMN "category" text,
  ADD COLUMN "regular_price_minor" bigint,
  ADD COLUMN "show_after_ticket_id" uuid
    REFERENCES "ticket_types" (id) ON DELETE SET NULL,
  -- No action: the form keeps a question a ticket asks (the guard below).
  ADD COLUMN "show_if_field_id" uuid REFERENCES "form_fields" (id),
  ADD COLUMN "show_if_op" text,
  -- Empty with no rule: a list column that is never NULL, as Prisma writes it.
  ADD COLUMN "show_if_values" text[] NOT NULL DEFAULT '{}',
  ADD CONSTRAINT "ticket_types_label" CHECK (
    (label IS NULL OR (char_length(label) BETWEEN 1 AND 24
                       AND label = btrim(label)))
    AND (label_tone IS NULL OR (label IS NOT NULL
                                AND label_tone BETWEEN 1 AND 5))),
  ADD CONSTRAINT "ticket_types_category" CHECK (
    category IS NULL OR (char_length(category) BETWEEN 1 AND 40
                         AND category = btrim(category))),
  -- Only above a paid ticket's price: a free ticket has nothing to cross out.
  ADD CONSTRAINT "ticket_types_regular_price" CHECK (
    regular_price_minor IS NULL
    OR (price_minor > 0 AND regular_price_minor > price_minor
        AND regular_price_minor <= 100000000)),
  ADD CONSTRAINT "ticket_types_show_after" CHECK (show_after_ticket_id <> id),
  ADD CONSTRAINT "ticket_types_show_if" CHECK (
    (show_if_field_id IS NULL AND show_if_op IS NULL
     AND cardinality(show_if_values) = 0)
    -- Each part tested for NULL first: a CHECK that comes out NULL passes.
    OR (show_if_field_id IS NOT NULL
        AND show_if_op IS NOT NULL
        AND show_if_op IN ('any_of', 'none_of')
        AND cardinality(show_if_values) BETWEEN 1 AND 50
        AND array_position(show_if_values, NULL) IS NULL));

-- A ticket's release and its question are looked up from the ticket only.
CREATE INDEX "ticket_types_show_after_idx" ON "ticket_types" (show_after_ticket_id)
  WHERE show_after_ticket_id IS NOT NULL;
CREATE INDEX "ticket_types_show_if_field_idx" ON "ticket_types" (show_if_field_id)
  WHERE show_if_field_id IS NOT NULL;

GRANT INSERT (label, label_tone, category, regular_price_minor,
    show_after_ticket_id, show_if_field_id, show_if_op, show_if_values),
  UPDATE (label, label_tone, category, regular_price_minor,
    show_after_ticket_id, show_if_field_id, show_if_op, show_if_values)
  ON "ticket_types" TO app_user;

DROP TRIGGER ticket_types_touch_updated_at ON "ticket_types";
CREATE TRIGGER ticket_types_touch_updated_at
  BEFORE UPDATE OF name, price_minor, capacity, max_per_person,
    waitlist_enabled, invite_only, closed_at, position, booking, team_min,
    team_max, available_from, available_until, hide_unavailable,
    waitlist_after, waitlist_auto, offer_hours, label, label_tone, category,
    regular_price_minor, show_after_ticket_id, show_if_field_id, show_if_op,
    show_if_values
  ON "ticket_types"
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- The options a question's answer can name: its option ids, or yes and no.
CREATE FUNCTION app.question_values(f public.form_fields)
  RETURNS text[]
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, public
  AS $$
  SELECT CASE
    WHEN f.kind = 'yes_no' THEN ARRAY['yes', 'no']
    ELSE coalesce((SELECT array_agg(o ->> 'id')
                     FROM jsonb_array_elements(
                       CASE WHEN jsonb_typeof(f.settings -> 'options') = 'array'
                            THEN f.settings -> 'options' ELSE '[]'::jsonb END) o),
                  ARRAY[]::text[])
  END
$$;

CREATE FUNCTION app.check_ticket_show_rules()
  RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  step uuid;
  hops int := 0;
  q public.form_fields;
BEGIN
  IF NEW.show_after_ticket_id IS NULL AND NEW.show_if_field_id IS NULL THEN
    RETURN NEW;
  END IF;
  -- One change at a time per event, so two edits can't make a ring or two
  -- questions between them.
  PERFORM 1 FROM public.events e WHERE e.id = NEW.event_id FOR NO KEY UPDATE;

  IF NEW.show_after_ticket_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.ticket_types t
                    WHERE t.id = NEW.show_after_ticket_id
                      AND t.event_id = NEW.event_id) THEN
      RAISE EXCEPTION 'ticket: release not this event' USING ERRCODE = 'P0001';
    END IF;
    step := NEW.show_after_ticket_id;
    WHILE step IS NOT NULL LOOP
      IF step = NEW.id THEN
        RAISE EXCEPTION 'ticket: release loop' USING ERRCODE = 'P0001';
      END IF;
      hops := hops + 1;
      -- An event has at most a few dozen tickets; this only stops a runaway.
      EXIT WHEN hops > 200;
      SELECT t.show_after_ticket_id INTO step
        FROM public.ticket_types t WHERE t.id = step;
    END LOOP;
  END IF;

  IF NEW.show_if_field_id IS NOT NULL THEN
    SELECT * INTO q FROM public.form_fields f WHERE f.id = NEW.show_if_field_id;
    IF NOT FOUND OR q.event_id <> NEW.event_id THEN
      RAISE EXCEPTION 'ticket: question not this event' USING ERRCODE = 'P0001';
    END IF;
    IF q.archived_at IS NOT NULL OR q.core IS NOT NULL
       OR q.kind NOT IN ('select', 'radio', 'checkboxes', 'yes_no') THEN
      RAISE EXCEPTION 'ticket: question not a choice' USING ERRCODE = 'P0001';
    END IF;
    IF q.show_if IS NOT NULL THEN
      RAISE EXCEPTION 'ticket: question has show if' USING ERRCODE = 'P0001';
    END IF;
    IF NOT (NEW.show_if_values <@ app.question_values(q)) THEN
      RAISE EXCEPTION 'ticket: answer not an option' USING ERRCODE = 'P0001';
    END IF;
    IF EXISTS (SELECT 1 FROM public.ticket_types t
                WHERE t.event_id = NEW.event_id AND t.id <> NEW.id
                  AND t.show_if_field_id IS NOT NULL
                  AND t.show_if_field_id <> NEW.show_if_field_id) THEN
      RAISE EXCEPTION 'ticket: one question per event' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER ticket_types_show_rules
  BEFORE INSERT OR UPDATE OF show_after_ticket_id, show_if_field_id,
    show_if_op, show_if_values, event_id
  ON "ticket_types"
  FOR EACH ROW EXECUTE FUNCTION app.check_ticket_show_rules();

-- The question a ticket asks stays as the tickets need it.
CREATE FUNCTION app.guard_ticket_question()
  RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  used text[];
BEGIN
  SELECT array_agg(DISTINCT v) INTO used
    FROM public.ticket_types t, unnest(t.show_if_values) v
   WHERE t.show_if_field_id = NEW.id;
  IF used IS NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.archived_at IS NOT NULL OR NEW.kind IS DISTINCT FROM OLD.kind
     OR NEW.show_if IS NOT NULL OR NOT (used <@ app.question_values(NEW)) THEN
    RAISE EXCEPTION 'form: question used by a ticket' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER form_fields_ticket_question
  BEFORE UPDATE OF archived_at, kind, show_if, settings ON "form_fields"
  FOR EACH ROW EXECUTE FUNCTION app.guard_ticket_question();

-- A copied event keeps how its tickets are presented, pointing at its own
-- tickets and questions. Sale dates and waiting-list settings stay behind,
-- as before.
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
      label, label_tone, category, regular_price_minor)
    SELECT pair.new_id, copy_id, t.name, t.price_minor, t.capacity,
      t.max_per_person, t.waitlist_enabled, t.invite_only, t.description,
      t.multi_day, t.transferable, t.position, t.fee_paid_by, t.booking,
      t.team_min, t.team_max, t.label, t.label_tone, t.category,
      t.regular_price_minor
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
$$;

-- Trigger and helper functions: nobody calls these directly (Supabase's
-- anon and authenticated roles get EXECUTE on new functions by default).
REVOKE ALL ON FUNCTION app.question_values(public.form_fields) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.check_ticket_show_rules() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.guard_ticket_question() FROM PUBLIC;
