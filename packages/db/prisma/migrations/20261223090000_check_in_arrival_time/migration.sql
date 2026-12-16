-- When a guest arrived, as the team saw it. A bulk check-in from Guests may
-- say they came in earlier: "15 min ago" after a rush let in on paper, or a
-- day of the event itself, entered days later by an organizer who forgot
-- (late check-in, as Zoho Backstage, Airmeet and Trellis allow).
--
-- Until now app.stamp_check_in set checked_in_at to the database's clock
-- whatever was sent. It still does, except for one case: a manual check-in
-- by someone who manages the event may carry an earlier time, and only
-- within limits the database holds, never what a browser could stretch:
--   * not in the future (a little ahead is clock skew, and becomes now);
--   * within the event's own days, on the event's clock: from the start of
--     its first day to the end of its last. No deadline after it ends:
--     attendance records stay correctable, and recorded_at shows how late
--     each one was entered;
--   * on an event with days, on the check-in's own day, so it can't be
--     filed under one day and dated on another;
--   * an event with no dates yet: at most 24 hours ago.
-- A scan, or a volunteer's check-in, is always now.
--
-- recorded_at keeps when the row was actually written, from the database's
-- clock, so a changed arrival time never hides when it was entered.

ALTER TABLE "check_ins"
  ADD COLUMN "recorded_at" timestamptz NOT NULL DEFAULT now();
-- Every check-in so far was written when it says it happened.
UPDATE "check_ins" SET "recorded_at" = "checked_in_at";

-- Prisma sends a value for a column defaulting to now(); the trigger below
-- replaces it, as it does checked_in_at (20261124110000_guests_stamp_grants).
GRANT INSERT ("recorded_at") ON "check_ins" TO app_user;

CREATE OR REPLACE FUNCTION app.stamp_check_in() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  sent timestamptz := NEW.checked_in_at;
  ev record;
  zone text;
  day_start timestamptz;
BEGIN
  NEW.recorded_at := now();
  NEW.checked_in_by := app.current_user_id();
  NEW.checked_in_at := now();
  -- What Prisma sends by default is the app's own now(): close enough to be
  -- treated as now. Only a time clearly earlier is an arrival time.
  IF sent IS NULL OR sent > now() - interval '1 minute'
     OR NEW.method <> 'manual' OR NOT app.manages_event(NEW.event_id) THEN
    RETURN NEW;
  END IF;

  SELECT e.starts_at, e.ends_at, e.time_zone INTO ev
    FROM public.events e WHERE e.id = NEW.event_id;
  zone := coalesce(ev.time_zone, 'UTC');
  IF ev.starts_at IS NULL OR ev.ends_at IS NULL THEN
    IF sent < now() - interval '24 hours' THEN
      RAISE EXCEPTION 'arrival time out of range' USING ERRCODE = 'P0001',
        HINT = 'An arrival time can be at most a day ago.';
    END IF;
  -- The event's days, as app.sync_event_days counts them: ending at
  -- midnight ends the day before.
  ELSIF sent < ((ev.starts_at AT TIME ZONE zone)::date::timestamp AT TIME ZONE zone)
     OR sent >= ((((ev.ends_at - interval '1 microsecond') AT TIME ZONE zone)::date
                  + 1)::timestamp AT TIME ZONE zone) THEN
    RAISE EXCEPTION 'arrival time out of range' USING ERRCODE = 'P0001',
      HINT = 'An arrival time must be on a day the event ran.';
  END IF;

  IF NEW.event_day_id IS NOT NULL THEN
    SELECT (d.day::timestamp AT TIME ZONE zone) INTO day_start
      FROM public.event_days d
      WHERE d.id = NEW.event_day_id AND d.event_id = NEW.event_id;
    IF day_start IS NOT NULL AND (sent < day_start
       OR sent >= ((day_start AT TIME ZONE zone) + interval '1 day') AT TIME ZONE zone) THEN
      RAISE EXCEPTION 'arrival time out of range' USING ERRCODE = 'P0001',
        HINT = 'An arrival time must be on the day they are checked in for.';
    END IF;
  END IF;
  NEW.checked_in_at := sent;
  RETURN NEW;
END
$$;
