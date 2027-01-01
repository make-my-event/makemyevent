-- Sub-events, part 4: a main event can send every guest to its sub-events.
--
-- main_registration: whether the main event takes registrations of its own
-- once it has public sub-events. Off by default: a fest's guests register in
-- each event, and its page lists the events where its Register card was.
-- On: a general entry pass as well, the main event's tickets as before.
-- An event with no public sub-event registers as always, whatever it says.

ALTER TABLE "events" ADD COLUMN "main_registration" boolean NOT NULL DEFAULT false;

-- An event already taking registrations keeps taking them when it gets its
-- first sub-event: turning its Register card off is the organizer's choice.
UPDATE "events" e SET main_registration = true
 WHERE EXISTS (SELECT 1 FROM "events" c WHERE c.parent_id = e.id)
   AND EXISTS (SELECT 1 FROM "registrations" r WHERE r.event_id = e.id);

-- Whether an event's guests register only in its sub-events: it says so,
-- and at least one sub-event is public (so the page has somewhere to send
-- them). Through the (parent_id, starts_at) index.
CREATE FUNCTION app.registers_in_sub_events(target uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM public.events e
       WHERE e.id = target AND NOT e.main_registration
         AND EXISTS (
           SELECT 1 FROM public.events c
            WHERE c.parent_id = e.id AND c.removed_at IS NULL
              AND c.status IN ('published', 'completed')
         )
    )
  $$;

REVOKE ALL ON FUNCTION app.registers_in_sub_events(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.registers_in_sub_events(uuid) TO app_user;

-- Its first sub-event, added or moved in: an event that already has guests
-- goes on taking registrations (above, for those that exist today).
CREATE FUNCTION app.keep_main_registration() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF NEW.parent_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR OLD.parent_id IS DISTINCT FROM NEW.parent_id) THEN
    UPDATE public.events m SET main_registration = true
     WHERE m.id = NEW.parent_id AND NOT m.main_registration
       AND NOT EXISTS (SELECT 1 FROM public.events c
                        WHERE c.parent_id = m.id AND c.id <> NEW.id)
       AND EXISTS (SELECT 1 FROM public.registrations r WHERE r.event_id = m.id);
  END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER events_keep_main_registration
  AFTER INSERT OR UPDATE OF parent_id ON "events"
  FOR EACH ROW EXECUTE FUNCTION app.keep_main_registration();

-- Turned on or off by whoever manages the main event (Sub-events section).
CREATE FUNCTION app.set_main_registration(main uuid, turn_on boolean)
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF app.current_user_id() IS NULL OR NOT app.manages_event(main) THEN
    RAISE EXCEPTION 'sub-event: not yours' USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.events SET main_registration = turn_on
   WHERE id = main AND parent_id IS NULL AND removed_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'sub-event: not yours' USING ERRCODE = 'P0001';
  END IF;
END
$$;

REVOKE ALL ON FUNCTION app.set_main_registration(uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_main_registration(uuid, boolean) TO app_user;

-- Registering: as in 20270121090000_sub_events, and refused on a main event
-- whose guests register in its sub-events.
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
  -- A main event whose guests register in its sub-events takes none itself.
  IF app.registers_in_sub_events(ev.id) THEN
    RAISE EXCEPTION 'registration: in sub-events' USING ERRCODE = 'P0001';
  END IF;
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
