-- Group Guests (20270103090000_group_guests): only the team's functions
-- write groups; guests are placed evenly as they check in (or register), a
-- team kept together; leaving a place or undoing the only check-in takes
-- them out; a hand move pins them; evening out, fewer groups, switching
-- when to place, starting over and switching off behave as planned; a
-- duplicated event copies the groups, not the guests. Rolled back.
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-0000000000e1', 'groups-host@test.local', 'Host'),
  ('aaaaaaaa-0000-4000-8000-0000000000e2', 'groups-stranger@test.local', 'Stranger');
INSERT INTO events (id, host_user_id, slug, title, currency, time_zone,
  starts_at, ends_at, venue_name) VALUES
  ('bbbbbbbb-0000-4000-8000-0000000000e1', 'aaaaaaaa-0000-4000-8000-0000000000e1',
   'groups-check', 'Groups', 'INR', 'Asia/Kolkata', now() + interval '1 day',
   now() + interval '1 day 3 hours', 'Hall');
UPDATE events SET status = 'published' WHERE id = 'bbbbbbbb-0000-4000-8000-0000000000e1';
INSERT INTO ticket_types (id, event_id, name) VALUES
  ('cccccccc-0000-4000-8000-0000000000e1', 'bbbbbbbb-0000-4000-8000-0000000000e1', 'Pass');

-- Ten guests on their own (g1 … g10), and a team of three, the Owls.
INSERT INTO registrations (id, event_id, ticket_type_id, attendee_name, attendee_email, source)
SELECT ('dddddddd-0000-4000-8000-0000000000' || lpad(i::text, 2, '0'))::uuid,
       'bbbbbbbb-0000-4000-8000-0000000000e1', 'cccccccc-0000-4000-8000-0000000000e1',
       'Guest ' || i, 'g' || i || '@test.local', 'invite'
  FROM generate_series(1, 10) AS s(i);
INSERT INTO registrations (id, event_id, ticket_type_id, attendee_name, attendee_email,
  source, booking_id, booking_seat, team_name)
SELECT ('dddddddd-0000-4000-8000-0000000000' || (20 + i))::uuid,
       'bbbbbbbb-0000-4000-8000-0000000000e1', 'cccccccc-0000-4000-8000-0000000000e1',
       'Owl ' || i, 'owl' || i || '@test.local', 'invite',
       'eeeeeeee-0000-4000-8000-0000000000e1', i, 'Owls'
  FROM generate_series(1, 3) AS s(i);
SET CONSTRAINTS ALL IMMEDIATE;

CREATE FUNCTION pg_temp.try(statement text) RETURNS text
  LANGUAGE plpgsql AS $$
DECLARE
  message text;
BEGIN
  EXECUTE statement;
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS message = MESSAGE_TEXT;
  RETURN message;
END
$$;

CREATE FUNCTION pg_temp.expect(what text, got text, wanted text) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  IF got IS DISTINCT FROM wanted THEN
    RAISE EXCEPTION '%: got %, wanted %', what, got, wanted;
  END IF;
END
$$;

CREATE FUNCTION pg_temp.as_user(who text) RETURNS void
  LANGUAGE sql AS $$
  SELECT set_config('app.user_id', who, true), set_config('app.aal', 'aal2', true);
$$;

-- Members per group, in order: "2,2,1".
CREATE FUNCTION pg_temp.sizes() RETURNS text
  LANGUAGE sql SECURITY DEFINER AS $$
  SELECT string_agg(n::text, ',' ORDER BY p) FROM (
    SELECT g."position" AS p, count(r.id) AS n
      FROM event_groups g LEFT JOIN registrations r ON r.group_id = g.id
     WHERE g.event_id = 'bbbbbbbb-0000-4000-8000-0000000000e1'
     GROUP BY g."position") s
$$;

-- The gap between the biggest group and the smallest.
CREATE FUNCTION pg_temp.spread() RETURNS text
  LANGUAGE sql SECURITY DEFINER AS $$
  SELECT (max(n) - min(n))::text FROM (
    SELECT count(r.id) AS n
      FROM event_groups g LEFT JOIN registrations r ON r.group_id = g.id
     WHERE g.event_id = 'bbbbbbbb-0000-4000-8000-0000000000e1'
     GROUP BY g.id) s
$$;

CREATE FUNCTION pg_temp.grouped() RETURNS text
  LANGUAGE sql SECURITY DEFINER AS $$
  SELECT count(*)::text FROM registrations
   WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000e1' AND group_id IS NOT NULL
$$;

CREATE FUNCTION pg_temp.group_of(guest text) RETURNS uuid
  LANGUAGE sql SECURITY DEFINER AS $$
  SELECT group_id FROM registrations
   WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000e1' AND attendee_email = guest || '@test.local'
$$;

CREATE FUNCTION pg_temp.id(guest text) RETURNS uuid
  LANGUAGE sql SECURITY DEFINER AS $$
  SELECT id FROM registrations
   WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000e1' AND attendee_email = guest || '@test.local'
$$;

CREATE FUNCTION pg_temp.group_at(pos int) RETURNS uuid
  LANGUAGE sql SECURITY DEFINER AS $$
  SELECT id FROM event_groups
   WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000e1' AND "position" = pos
$$;

-- Checked in, as the scanner or Guests writes it.
CREATE FUNCTION pg_temp.check_in(guest text) RETURNS void
  LANGUAGE sql SECURITY DEFINER AS $$
  INSERT INTO check_ins (registration_id, event_id, method)
  VALUES (pg_temp.id(guest), 'bbbbbbbb-0000-4000-8000-0000000000e1', 'scan');
$$;

CREATE FUNCTION pg_temp.set_up(enabled boolean, mode text, names text[]) RETURNS text
  LANGUAGE sql AS $$
  SELECT pg_temp.try(format('SELECT app.set_up_groups(%L, %L, %L, %L::text[])',
    'bbbbbbbb-0000-4000-8000-0000000000e1', enabled, mode, names))
$$;

GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO app_user;

-- ---------------------------------------------------------------------------
-- Only the functions write; only the team may call them.
-- ---------------------------------------------------------------------------

SET LOCAL ROLE app_user;
SELECT pg_temp.as_user('aaaaaaaa-0000-4000-8000-0000000000e1');
SELECT pg_temp.expect('no direct group rows',
  pg_temp.try($$INSERT INTO event_groups (event_id, "position")
    VALUES ('bbbbbbbb-0000-4000-8000-0000000000e1', 0)$$),
  'permission denied for table event_groups');
SELECT pg_temp.expect('no direct group on a guest',
  pg_temp.try($$UPDATE registrations SET group_id = NULL
    WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000e1'$$),
  'permission denied for table registrations');
SELECT pg_temp.expect('no placing by hand from outside',
  pg_temp.try($$SELECT app.place_in_group('dddddddd-0000-4000-8000-000000000001')$$),
  'permission denied for function place_in_group');

SELECT pg_temp.as_user('aaaaaaaa-0000-4000-8000-0000000000e2');
SELECT pg_temp.expect('a stranger sets up nothing',
  pg_temp.set_up(true, 'check_in', ARRAY['', '', '']), 'not allowed');

SELECT pg_temp.as_user('aaaaaaaa-0000-4000-8000-0000000000e1');
SELECT pg_temp.expect('one group is not groups',
  pg_temp.set_up(true, 'check_in', ARRAY['Solo']), 'groups: bad input');
SELECT pg_temp.expect('fifty-one groups',
  pg_temp.set_up(true, 'check_in', array_fill(''::text, ARRAY[51])), 'groups: bad input');
SELECT pg_temp.expect('same name twice, whatever the case',
  pg_temp.set_up(true, 'check_in', ARRAY['Table A', 'table a']), 'group name taken');
SELECT pg_temp.expect('a name too long',
  pg_temp.set_up(true, 'check_in', ARRAY[repeat('x', 41), '']), 'groups: bad input');
SELECT pg_temp.expect('a made-up mode',
  pg_temp.set_up(true, 'arrival', ARRAY['', '']), 'groups: bad input');
SELECT pg_temp.expect('on with no groups yet',
  pg_temp.set_up(true, 'check_in', NULL), 'groups: bad input');

-- Three groups, the second named, placed at check-in: no one yet.
SELECT pg_temp.expect('set up',
  pg_temp.set_up(true, 'check_in', ARRAY['', '  Table B ', '']), 'ok');
SELECT pg_temp.expect('names kept trimmed, empty as none',
  (SELECT string_agg(coalesce(name, '-'), ',' ORDER BY "position") FROM event_groups
    WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000e1'), '-,Table B,-');
SELECT pg_temp.expect('no one checked in, no one placed', pg_temp.sizes(), '0,0,0');
RESET ROLE;

-- ---------------------------------------------------------------------------
-- Placing at check-in
-- ---------------------------------------------------------------------------

SELECT pg_temp.check_in('g' || i) FROM generate_series(1, 6) AS s(i);
SELECT pg_temp.expect('six check-ins, evenly', pg_temp.sizes(), '2,2,2');

SELECT pg_temp.check_in('owl' || i) FROM generate_series(1, 3) AS s(i);
SELECT pg_temp.expect('a team stays together',
  (SELECT count(DISTINCT group_id)::text FROM registrations
    WHERE booking_id = 'eeeeeeee-0000-4000-8000-0000000000e1'), '1');
SELECT pg_temp.expect('nine placed', pg_temp.grouped(), '9');

-- Undoing someone's only check-in takes them out.
DELETE FROM check_ins WHERE registration_id = pg_temp.id('g1');
SELECT pg_temp.expect('undone, out', pg_temp.group_of('g1')::text, NULL);

-- Leaving their place does too.
UPDATE registrations SET status = 'cancelled' WHERE id = pg_temp.id('g3');
SELECT pg_temp.expect('cancelled, out', pg_temp.group_of('g3')::text, NULL);
UPDATE registrations SET status = 'confirmed' WHERE id = pg_temp.id('g3');
SELECT pg_temp.expect('restored and still checked in, placed again',
  (pg_temp.group_of('g3') IS NOT NULL)::text, 'true');

-- ---------------------------------------------------------------------------
-- By hand, evening out
-- ---------------------------------------------------------------------------

SET LOCAL ROLE app_user;
SELECT pg_temp.as_user('aaaaaaaa-0000-4000-8000-0000000000e1');
SELECT pg_temp.expect('a group from another event',
  pg_temp.try(format('SELECT app.set_guest_group(%L, gen_random_uuid())', pg_temp.id('g2'))),
  'groups: bad input');
UPDATE registrations SET status = 'cancelled' WHERE id = pg_temp.id('g9');
SELECT pg_temp.expect('a cancelled guest can''t be moved',
  pg_temp.try(format('SELECT app.set_guest_group(%L, %L)', pg_temp.id('g9'), pg_temp.group_at(0))),
  'groups: not confirmed');
UPDATE registrations SET status = 'confirmed' WHERE id = pg_temp.id('g9');
SELECT pg_temp.expect('moved by hand though not checked in',
  pg_temp.try(format('SELECT app.set_guest_group(%L, %L)', pg_temp.id('g1'), pg_temp.group_at(0))),
  'ok');
SELECT pg_temp.expect('g2 to the first group',
  pg_temp.try(format('SELECT app.set_guest_group(%L, %L)', pg_temp.id('g2'), pg_temp.group_at(0))),
  'ok');
SELECT pg_temp.expect('g4 to the first group too',
  pg_temp.try(format('SELECT app.set_guest_group(%L, %L)', pg_temp.id('g4'), pg_temp.group_at(0))),
  'ok');
SELECT pg_temp.expect('g5 to the first group too',
  pg_temp.try(format('SELECT app.set_guest_group(%L, %L)', pg_temp.id('g5'), pg_temp.group_at(0))),
  'ok');
SELECT pg_temp.expect('even out', pg_temp.try($$SELECT app.even_out_groups(
  'bbbbbbbb-0000-4000-8000-0000000000e1')$$), 'ok');
SELECT pg_temp.expect('hand moves stay put',
  (SELECT count(*)::text FROM registrations
    WHERE group_pinned AND group_id = pg_temp.group_at(0)), '4');
SELECT pg_temp.expect('taken out by hand: pinned, no group',
  pg_temp.try(format('SELECT app.set_guest_group(%L, NULL)', pg_temp.id('g6'))), 'ok');
SELECT pg_temp.expect('out', pg_temp.group_of('g6')::text, NULL);
SELECT pg_temp.expect('back to automatic',
  pg_temp.try(format('SELECT app.set_guest_group(%L, NULL, true)', pg_temp.id('g6'))), 'ok');
SELECT pg_temp.expect('placed again', (pg_temp.group_of('g6') IS NOT NULL)::text, 'true');
SELECT pg_temp.expect('auto with a group',
  pg_temp.try(format('SELECT app.set_guest_group(%L, %L, true)', pg_temp.id('g6'), pg_temp.group_at(0))),
  'groups: bad input');
RESET ROLE;

-- g1 had no check-in: a hand move still placed them (pinned). Undo that.
SET LOCAL ROLE app_user;
SELECT pg_temp.as_user('aaaaaaaa-0000-4000-8000-0000000000e1');
SELECT pg_temp.try(format('SELECT app.set_guest_group(%L, NULL, true)', pg_temp.id('g1')));
SELECT pg_temp.expect('not checked in, automatic: no group',
  pg_temp.group_of('g1')::text, NULL);
RESET ROLE;

-- ---------------------------------------------------------------------------
-- Switching when to place, fewer groups, starting over, off
-- ---------------------------------------------------------------------------

SET LOCAL ROLE app_user;
SELECT pg_temp.as_user('aaaaaaaa-0000-4000-8000-0000000000e1');
SELECT pg_temp.expect('as they register', pg_temp.set_up(true, 'register', NULL), 'ok');
SELECT pg_temp.expect('everyone confirmed is placed', pg_temp.grouped(), '13');
SELECT pg_temp.expect('back to check-in', pg_temp.set_up(true, 'check_in', NULL), 'ok');
SELECT pg_temp.expect('only the checked in and the hand-moved stay',
  pg_temp.grouped(), '8');

SELECT pg_temp.expect('two groups', pg_temp.set_up(true, 'check_in', ARRAY['Red', 'Blue']), 'ok');
SELECT pg_temp.expect('the third group''s guests placed again', pg_temp.grouped(), '8');
SELECT pg_temp.expect('names changed', (SELECT string_agg(name, ',' ORDER BY "position")
  FROM event_groups WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000e1'), 'Red,Blue');

SELECT pg_temp.expect('start over', pg_temp.try($$SELECT app.start_groups_over(
  'bbbbbbbb-0000-4000-8000-0000000000e1')$$), 'ok');
SELECT pg_temp.expect('no hand moves left',
  (SELECT count(*)::text FROM registrations
    WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000e1' AND group_pinned), '0');
SELECT pg_temp.expect('everyone checked in placed again', pg_temp.grouped(), '8');
SELECT pg_temp.expect('even after starting over', (pg_temp.spread()::int <= 3)::text, 'true');

SELECT pg_temp.expect('off', pg_temp.set_up(false, 'check_in', NULL), 'ok');
SELECT pg_temp.expect('off keeps the groups', pg_temp.grouped(), '8');
SELECT pg_temp.expect('no evening out while off', pg_temp.try($$SELECT app.even_out_groups(
  'bbbbbbbb-0000-4000-8000-0000000000e1')$$), 'groups: off');
RESET ROLE;

SELECT pg_temp.check_in('g7');
SELECT pg_temp.expect('off: a check-in places no one', pg_temp.group_of('g7')::text, NULL);

-- A new event starts with groups off, and a new guest in no group,
-- whatever the insert says.
INSERT INTO events (id, host_user_id, slug, title, currency, time_zone,
  starts_at, ends_at, groups_enabled, group_mode) VALUES
  ('bbbbbbbb-0000-4000-8000-0000000000e2', 'aaaaaaaa-0000-4000-8000-0000000000e1',
   'groups-check-two', 'Groups two', 'INR', 'Asia/Kolkata', now() + interval '1 day',
   now() + interval '1 day 3 hours', true, 'register');
SELECT pg_temp.expect('new event, groups off',
  (SELECT format('%s,%s', groups_enabled, group_mode) FROM events
    WHERE id = 'bbbbbbbb-0000-4000-8000-0000000000e2'), 'f,check_in');
INSERT INTO registrations (event_id, ticket_type_id, attendee_name, attendee_email,
  source, group_id, group_pinned)
VALUES ('bbbbbbbb-0000-4000-8000-0000000000e1', 'cccccccc-0000-4000-8000-0000000000e1',
  'Sneaky', 'sneaky@test.local', 'invite', pg_temp.group_at(0), true);
SELECT pg_temp.expect('new guest, no group sent through',
  (SELECT format('%s,%s', group_id IS NULL, group_pinned) FROM registrations
    WHERE attendee_email = 'sneaky@test.local'), 't,f');

-- Every change is in the audit log.
SELECT pg_temp.expect('audited', (SELECT string_agg(DISTINCT action, ',' ORDER BY action)
  FROM audit_log WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000e1'
   AND action LIKE 'group%' OR (event_id = 'bbbbbbbb-0000-4000-8000-0000000000e1'
   AND action = 'guest.group_moved')),
  'groups.evened_out,groups.set_up,groups.started_over,guest.group_moved');

-- The team sees the groups; a stranger doesn't.
SET LOCAL ROLE app_user;
SELECT pg_temp.as_user('aaaaaaaa-0000-4000-8000-0000000000e2');
SELECT pg_temp.expect('a stranger sees no groups',
  (SELECT count(*)::text FROM event_groups
    WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000e1'), '0');
SELECT pg_temp.as_user('aaaaaaaa-0000-4000-8000-0000000000e1');
SELECT pg_temp.expect('the team sees them',
  (SELECT count(*)::text FROM event_groups
    WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000e1'), '2');

-- A copy keeps the groups and their setting, not the guests.
SELECT pg_temp.expect('duplicated', pg_temp.try($$SELECT app.duplicate_event(
  'bbbbbbbb-0000-4000-8000-0000000000e1', 'groups-check-copy', 'Groups copy')$$), 'ok');
SELECT pg_temp.expect('the copy''s groups',
  (SELECT string_agg(g.name, ',' ORDER BY g."position") FROM event_groups g
     JOIN events e ON e.id = g.event_id WHERE e.slug = 'groups-check-copy'), 'Red,Blue');
RESET ROLE;
SELECT pg_temp.expect('the copy''s setting',
  (SELECT format('%s,%s', groups_enabled, group_mode) FROM events
    WHERE slug = 'groups-check-copy'), 'f,check_in');

-- The guest's own ticket page shows their group, only while groups are on.
UPDATE events SET groups_enabled = true
 WHERE id = 'bbbbbbbb-0000-4000-8000-0000000000e1';
SELECT pg_temp.expect('the ticket page names the group',
  (SELECT (app.ticket_view(r.id, r.event_id) ->> 'group')
          = coalesce(g.name, 'Group ' || (g."position" + 1))
     FROM registrations r JOIN event_groups g ON g.id = r.group_id
    WHERE r.event_id = 'bbbbbbbb-0000-4000-8000-0000000000e1'
      AND r.status = 'confirmed'
    ORDER BY r.id LIMIT 1)::text, 'true');
UPDATE events SET groups_enabled = false
 WHERE id = 'bbbbbbbb-0000-4000-8000-0000000000e1';
SELECT pg_temp.expect('groups off: the ticket page says nothing',
  (SELECT (app.ticket_view(r.id, r.event_id) ->> 'group') IS NULL
     FROM registrations r
    WHERE r.event_id = 'bbbbbbbb-0000-4000-8000-0000000000e1'
      AND r.group_id IS NOT NULL
    ORDER BY r.id LIMIT 1)::text, 'true');

ROLLBACK;
