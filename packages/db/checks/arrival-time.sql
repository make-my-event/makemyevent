-- The arrival time a bulk check-in may give (20261223090000_check_in_arrival_time):
-- an organizer's manual check-in may say earlier, within a day and on the
-- check-in's own event day; anyone else's, and any scan, is now. Rolled back.
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-000000000001', 'host@test.local', 'Host'),
  ('aaaaaaaa-0000-4000-8000-000000000002', 'vol@test.local', 'Vol');
-- One event with no dates, and one that ran on two days and ended
-- yesterday at midnight (UTC): three and two days ago.
INSERT INTO events (id, host_user_id, slug, title) VALUES
  ('bbbbbbbb-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001', 'arrive-nodays', 'No dates');
INSERT INTO events (id, host_user_id, slug, title, time_zone, starts_at, ends_at) VALUES
  ('bbbbbbbb-0000-4000-8000-000000000002', 'aaaaaaaa-0000-4000-8000-000000000001', 'arrive-ended', 'Ended', 'UTC',
   (date_trunc('day', now() AT TIME ZONE 'UTC') - interval '3 days') AT TIME ZONE 'UTC',
   (date_trunc('day', now() AT TIME ZONE 'UTC') - interval '1 day') AT TIME ZONE 'UTC');
INSERT INTO event_members (event_id, email, display_name, role, user_id, joined_at) VALUES
  ('bbbbbbbb-0000-4000-8000-000000000001', 'vol@test.local', 'Vol', 'volunteer', 'aaaaaaaa-0000-4000-8000-000000000002', now());
INSERT INTO ticket_types (id, event_id, name) VALUES
  ('cccccccc-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000001', 'T'),
  ('cccccccc-0000-4000-8000-000000000002', 'bbbbbbbb-0000-4000-8000-000000000002', 'T');
INSERT INTO registrations (id, event_id, ticket_type_id, attendee_name, attendee_email, source)
  SELECT format('dddddddd-0000-4000-8000-00000000000%s', n)::uuid,
         CASE WHEN n < 7 THEN 'bbbbbbbb-0000-4000-8000-000000000001' ELSE 'bbbbbbbb-0000-4000-8000-000000000002' END::uuid,
         CASE WHEN n < 7 THEN 'cccccccc-0000-4000-8000-000000000001' ELSE 'cccccccc-0000-4000-8000-000000000002' END::uuid,
         format('G%s', n), format('g%s@test.local', n), 'invite'
  FROM generate_series(1, 9) n;

-- The statement's error hint (or its code), or ok.
CREATE FUNCTION pg_temp.try(statement text) RETURNS text
  LANGUAGE plpgsql AS $$
DECLARE
  hint text;
  state text;
BEGIN
  EXECUTE statement;
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS hint = PG_EXCEPTION_HINT, state = RETURNED_SQLSTATE;
  RETURN coalesce(nullif(hint, ''), state);
END
$$;

CREATE FUNCTION pg_temp.expect(what text, got text, wanted text) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  IF got IS DISTINCT FROM wanted AND NOT (wanted LIKE '%...' AND got LIKE replace(wanted, '...', '%')) THEN
    RAISE EXCEPTION '%: got %, wanted %', what, got, wanted;
  END IF;
END
$$;

-- How long before now this guest's check-in says they arrived, in minutes,
-- and whether it was recorded now.
CREATE FUNCTION pg_temp.ago(guest int) RETURNS text LANGUAGE sql AS $$
  SELECT round(extract(epoch FROM now() - checked_in_at) / 60)::text
         || CASE WHEN recorded_at = now() THEN ' recorded now' ELSE ' recorded earlier' END
  FROM check_ins
  WHERE registration_id = format('dddddddd-0000-4000-8000-00000000000%s', guest)::uuid $$;

-- A manual check-in (or another method) dated as given, filed under the
-- event day so many days from today, if the event has one.
CREATE FUNCTION pg_temp.check_in(guest int, event int, arrived text,
  day_offset int DEFAULT 0, method text DEFAULT 'manual')
  RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.try(format(
    'INSERT INTO check_ins (registration_id, event_id, event_day_id, method, checked_in_at) '
    'VALUES (%L, %L, (SELECT id FROM event_days WHERE event_id = %L '
    'AND day = (now() AT TIME ZONE ''UTC'')::date + %s), %L, %s)',
    format('dddddddd-0000-4000-8000-00000000000%s', guest),
    format('bbbbbbbb-0000-4000-8000-00000000000%s', event),
    format('bbbbbbbb-0000-4000-8000-00000000000%s', event),
    day_offset, method, arrived)) $$;

-- Midnight UTC, so many days from today, plus a time of day.
CREATE FUNCTION pg_temp.at(day_offset int, clock text) RETURNS text
  LANGUAGE sql AS $$
  SELECT format($f$((date_trunc('day', now() AT TIME ZONE 'UTC') + interval '%s days' + %L::interval) AT TIME ZONE 'UTC')$f$,
    day_offset, clock) $$;

-- The host, at the second step, under the policies.
SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-000000000001', true),
       set_config('app.aal', 'aal2', true);
SET LOCAL ROLE app_user;

SELECT pg_temp.expect('15 minutes ago', pg_temp.check_in(1, 1, $$now() - interval '15 minutes'$$), 'ok');
SELECT pg_temp.expect('kept, entered now', pg_temp.ago(1), '15 recorded now');
SELECT pg_temp.expect('what Prisma sends', pg_temp.check_in(2, 1, $$now() - interval '2 seconds'$$), 'ok');
SELECT pg_temp.expect('is now', pg_temp.ago(2), '0 recorded now');
SELECT pg_temp.expect('the future', pg_temp.check_in(3, 1, $$now() + interval '1 hour'$$), 'ok');
SELECT pg_temp.expect('becomes now', pg_temp.ago(3), '0 recorded now');
SELECT pg_temp.expect('a scan', pg_temp.check_in(4, 1, $$now() - interval '15 minutes'$$, 0, 'scan'), 'ok');
SELECT pg_temp.expect('is always now', pg_temp.ago(4), '0 recorded now');
SELECT pg_temp.expect('over a day ago', pg_temp.check_in(5, 1, $$now() - interval '25 hours'$$),
  'An arrival time can be at most a day ago.');
SELECT pg_temp.expect('nothing written', coalesce(pg_temp.ago(5), 'none'), 'none');

-- Days after the event ended: a late check-in, on a day it ran, kept.
SELECT pg_temp.expect('late, on the first day', pg_temp.check_in(7, 2, pg_temp.at(-3, '10:00'), -3), 'ok');
SELECT pg_temp.expect('kept, entered now', pg_temp.ago(7), (round(extract(epoch FROM
  now() - ((date_trunc('day', now() AT TIME ZONE 'UTC') - interval '3 days' + interval '10 hours') AT TIME ZONE 'UTC')) / 60))::text || ' recorded now');
SELECT pg_temp.expect('filed under another day', pg_temp.check_in(8, 2, pg_temp.at(-2, '10:00'), -3),
  'An arrival time must be on the day they are checked in for.');
SELECT pg_temp.expect('before the event', pg_temp.check_in(9, 2, pg_temp.at(-4, '23:00'), -3),
  'An arrival time must be on a day the event ran.');
SELECT pg_temp.expect('after the event', pg_temp.check_in(9, 2, pg_temp.at(-1, '09:00')),
  'An arrival time must be on a day the event ran.');
SELECT pg_temp.expect('the last day', pg_temp.check_in(9, 2, pg_temp.at(-2, '23:30'), -2), 'ok');

-- A volunteer checks in at the door: now, whatever is sent.
RESET ROLE;
SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-000000000002', true);
SET LOCAL ROLE app_user;
SELECT pg_temp.expect('volunteer, earlier', pg_temp.check_in(6, 1, $$now() - interval '15 minutes'$$), 'ok');
SELECT pg_temp.expect('volunteer, now', pg_temp.ago(6), '0 recorded now');

RESET ROLE;
DO $$ BEGIN RAISE NOTICE 'arrival time: as expected'; END $$;
ROLLBACK;
