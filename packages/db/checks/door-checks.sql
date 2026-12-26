-- Door checks (20270104090000_door_checks): only the team's function picks
-- the questions door staff see (up to three, never email, phone, a file,
-- consent, a heading or a core question) and turns on "Ask before letting
-- in"; volunteers can read the chosen answers; a question archived or turned
-- into a hidden kind leaves the door; a new event starts with none; a
-- duplicated event keeps them. Rolled back.
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-0000000000f1', 'door-host@test.local', 'Host'),
  ('aaaaaaaa-0000-4000-8000-0000000000f2', 'door-helper@test.local', 'Helper'),
  ('aaaaaaaa-0000-4000-8000-0000000000f3', 'door-stranger@test.local', 'Stranger');
INSERT INTO events (id, host_user_id, slug, title, currency, time_zone,
  starts_at, ends_at, venue_name, door_confirm) VALUES
  ('bbbbbbbb-0000-4000-8000-0000000000f1', 'aaaaaaaa-0000-4000-8000-0000000000f1',
   'door-check', 'Door', 'INR', 'Asia/Kolkata', now() + interval '1 day',
   now() + interval '1 day 3 hours', 'Hall', true);
INSERT INTO event_members (event_id, user_id, role, display_name, email, joined_at) VALUES
  ('bbbbbbbb-0000-4000-8000-0000000000f1', 'aaaaaaaa-0000-4000-8000-0000000000f2',
   'volunteer', 'Helper', 'door-helper@test.local', now());
INSERT INTO ticket_types (id, event_id, name) VALUES
  ('cccccccc-0000-4000-8000-0000000000f1', 'bbbbbbbb-0000-4000-8000-0000000000f1', 'Pass');

-- Questions: college (f1), size (f2), age (f3), student (f4), phone (f5),
-- a file (f6).
INSERT INTO form_fields (id, event_id, kind, label, position, settings) VALUES
  ('ffffffff-0000-4000-8000-0000000000f1', 'bbbbbbbb-0000-4000-8000-0000000000f1', 'short_text', 'College', 10, '{}'),
  ('ffffffff-0000-4000-8000-0000000000f2', 'bbbbbbbb-0000-4000-8000-0000000000f1', 'select', 'T-shirt size', 11, '{"options":["S","M","L"]}'),
  ('ffffffff-0000-4000-8000-0000000000f3', 'bbbbbbbb-0000-4000-8000-0000000000f1', 'number', 'Age', 12, '{}'),
  ('ffffffff-0000-4000-8000-0000000000f4', 'bbbbbbbb-0000-4000-8000-0000000000f1', 'yes_no', 'Student', 13, '{}'),
  ('ffffffff-0000-4000-8000-0000000000f5', 'bbbbbbbb-0000-4000-8000-0000000000f1', 'phone', 'Phone', 14, '{}'),
  ('ffffffff-0000-4000-8000-0000000000f6', 'bbbbbbbb-0000-4000-8000-0000000000f1', 'file', 'ID card', 15, '{}');
INSERT INTO registrations (id, event_id, ticket_type_id, attendee_name, attendee_email, source) VALUES
  ('dddddddd-0000-4000-8000-0000000000f1', 'bbbbbbbb-0000-4000-8000-0000000000f1',
   'cccccccc-0000-4000-8000-0000000000f1', 'Asha', 'asha@test.local', 'invite');
INSERT INTO registration_answers (registration_id, event_id, field_id, value) VALUES
  ('dddddddd-0000-4000-8000-0000000000f1', 'bbbbbbbb-0000-4000-8000-0000000000f1',
   'ffffffff-0000-4000-8000-0000000000f1', '"IIT Madras"');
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

-- The door questions in order: "College,T-shirt size".
CREATE FUNCTION pg_temp.picked(event uuid) RETURNS text
  LANGUAGE sql SECURITY DEFINER AS $$
  SELECT coalesce(string_agg(label, ',' ORDER BY door_check), '')
    FROM form_fields WHERE event_id = event AND door_check IS NOT NULL
$$;

-- A new event starts with none, whatever is sent.
SELECT pg_temp.expect('a new event does not ask',
  (SELECT door_confirm::text FROM events WHERE id = 'bbbbbbbb-0000-4000-8000-0000000000f1'),
  'false');

SET LOCAL ROLE app_user;

-- Nobody writes them directly.
SELECT pg_temp.as_user('aaaaaaaa-0000-4000-8000-0000000000f1');
SELECT pg_temp.expect('the host cannot set a door question directly',
  pg_temp.try($$UPDATE form_fields SET door_check = 1
    WHERE id = 'ffffffff-0000-4000-8000-0000000000f1'$$),
  'permission denied for table form_fields');
SELECT pg_temp.expect('nor the switch',
  pg_temp.try($$UPDATE events SET door_confirm = true
    WHERE id = 'bbbbbbbb-0000-4000-8000-0000000000f1'$$),
  'permission denied for table events');

-- Volunteers and strangers can't use the function.
SELECT pg_temp.as_user('aaaaaaaa-0000-4000-8000-0000000000f2');
SELECT pg_temp.expect('a volunteer cannot pick',
  pg_temp.try($$SELECT app.set_door_checks('bbbbbbbb-0000-4000-8000-0000000000f1',
    ARRAY['ffffffff-0000-4000-8000-0000000000f1']::uuid[], true)$$), 'not allowed');
SELECT pg_temp.as_user('aaaaaaaa-0000-4000-8000-0000000000f3');
SELECT pg_temp.expect('nor a stranger',
  pg_temp.try($$SELECT app.set_door_checks('bbbbbbbb-0000-4000-8000-0000000000f1',
    ARRAY['ffffffff-0000-4000-8000-0000000000f1']::uuid[], true)$$), 'not allowed');

-- The host picks, in order, and the switch.
SELECT pg_temp.as_user('aaaaaaaa-0000-4000-8000-0000000000f1');
SELECT pg_temp.expect('the host picks two',
  pg_temp.try($$SELECT app.set_door_checks('bbbbbbbb-0000-4000-8000-0000000000f1',
    ARRAY['ffffffff-0000-4000-8000-0000000000f2', 'ffffffff-0000-4000-8000-0000000000f1']::uuid[], true)$$), 'ok');
SELECT pg_temp.expect('in the order given',
  pg_temp.picked('bbbbbbbb-0000-4000-8000-0000000000f1'), 'T-shirt size,College');
SELECT pg_temp.expect('the switch is on',
  (SELECT door_confirm::text FROM events WHERE id = 'bbbbbbbb-0000-4000-8000-0000000000f1'), 'true');

-- Refused: four, a phone, a file, a core question, the same one twice,
-- another event's question, an empty id.
SELECT pg_temp.expect('four is too many',
  pg_temp.try($$SELECT app.set_door_checks('bbbbbbbb-0000-4000-8000-0000000000f1',
    ARRAY['ffffffff-0000-4000-8000-0000000000f1', 'ffffffff-0000-4000-8000-0000000000f2',
          'ffffffff-0000-4000-8000-0000000000f3', 'ffffffff-0000-4000-8000-0000000000f4']::uuid[], false)$$),
  'door checks: bad input');
SELECT pg_temp.expect('a phone never shows',
  pg_temp.try($$SELECT app.set_door_checks('bbbbbbbb-0000-4000-8000-0000000000f1',
    ARRAY['ffffffff-0000-4000-8000-0000000000f5']::uuid[], false)$$), 'door checks: bad input');
SELECT pg_temp.expect('nor a file',
  pg_temp.try($$SELECT app.set_door_checks('bbbbbbbb-0000-4000-8000-0000000000f1',
    ARRAY['ffffffff-0000-4000-8000-0000000000f6']::uuid[], false)$$), 'door checks: bad input');
SELECT pg_temp.expect('nor the email question',
  pg_temp.try(format($$SELECT app.set_door_checks('bbbbbbbb-0000-4000-8000-0000000000f1',
    ARRAY[%L]::uuid[], false)$$,
    (SELECT id FROM form_fields WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000f1'
       AND core = 'email'))), 'door checks: bad input');
SELECT pg_temp.expect('nor one twice',
  pg_temp.try($$SELECT app.set_door_checks('bbbbbbbb-0000-4000-8000-0000000000f1',
    ARRAY['ffffffff-0000-4000-8000-0000000000f1', 'ffffffff-0000-4000-8000-0000000000f1']::uuid[], false)$$),
  'door checks: bad input');
SELECT pg_temp.expect('nor an empty id',
  pg_temp.try($$SELECT app.set_door_checks('bbbbbbbb-0000-4000-8000-0000000000f1',
    ARRAY[NULL]::uuid[], false)$$), 'door checks: bad input');
SELECT pg_temp.expect('a refusal changes nothing',
  pg_temp.picked('bbbbbbbb-0000-4000-8000-0000000000f1'), 'T-shirt size,College');

-- The volunteer reads the chosen answer at the door.
SELECT pg_temp.as_user('aaaaaaaa-0000-4000-8000-0000000000f2');
SELECT pg_temp.expect('the volunteer sees the answer',
  (SELECT a.value #>> '{}' FROM registration_answers a
     JOIN form_fields f ON f.id = a.field_id
    WHERE a.registration_id = 'dddddddd-0000-4000-8000-0000000000f1'
      AND f.door_check IS NOT NULL), 'IIT Madras');
SELECT pg_temp.as_user('aaaaaaaa-0000-4000-8000-0000000000f3');
SELECT pg_temp.expect('a stranger sees nothing',
  (SELECT count(*)::text FROM registration_answers
    WHERE registration_id = 'dddddddd-0000-4000-8000-0000000000f1'), '0');

-- Turning a door question into a phone takes it off the door.
SELECT pg_temp.as_user('aaaaaaaa-0000-4000-8000-0000000000f1');
SELECT pg_temp.expect('turned into a phone',
  pg_temp.try($$UPDATE form_fields SET kind = 'phone'
    WHERE id = 'ffffffff-0000-4000-8000-0000000000f2'$$), 'ok');
SELECT pg_temp.expect('it left the door',
  pg_temp.picked('bbbbbbbb-0000-4000-8000-0000000000f1'), 'College');
-- Archiving one does too.
SELECT pg_temp.expect('archived',
  pg_temp.try($$UPDATE form_fields SET archived_at = now(), position = NULL
    WHERE id = 'ffffffff-0000-4000-8000-0000000000f1'$$), 'ok');
SELECT pg_temp.expect('it left the door too',
  pg_temp.picked('bbbbbbbb-0000-4000-8000-0000000000f1'), '');

-- Picking none clears them; the switch can stay on.
SELECT pg_temp.expect('pick again',
  pg_temp.try($$SELECT app.set_door_checks('bbbbbbbb-0000-4000-8000-0000000000f1',
    ARRAY['ffffffff-0000-4000-8000-0000000000f3', 'ffffffff-0000-4000-8000-0000000000f4']::uuid[], true)$$), 'ok');
SELECT pg_temp.expect('none',
  pg_temp.try($$SELECT app.set_door_checks('bbbbbbbb-0000-4000-8000-0000000000f1',
    '{}'::uuid[], true)$$), 'ok');
SELECT pg_temp.expect('cleared', pg_temp.picked('bbbbbbbb-0000-4000-8000-0000000000f1'), '');
SELECT pg_temp.expect('set again',
  pg_temp.try($$SELECT app.set_door_checks('bbbbbbbb-0000-4000-8000-0000000000f1',
    ARRAY['ffffffff-0000-4000-8000-0000000000f4', 'ffffffff-0000-4000-8000-0000000000f3']::uuid[], true)$$), 'ok');

-- A copy keeps the questions and the switch.
SELECT pg_temp.expect('duplicated', pg_temp.try($$SELECT app.duplicate_event(
  'bbbbbbbb-0000-4000-8000-0000000000f1', 'door-check-copy', 'Door copy')$$), 'ok');
RESET ROLE;
SELECT pg_temp.expect('the copy''s questions',
  pg_temp.picked((SELECT id FROM events WHERE slug = 'door-check-copy')), 'Student,Age');
SELECT pg_temp.expect('the copy''s switch',
  (SELECT door_confirm::text FROM events WHERE slug = 'door-check-copy'), 'true');

SELECT pg_temp.expect('every change is logged',
  (SELECT count(*)::text FROM audit_log
    WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000f1' AND action = 'door_checks.set'), '4');

ROLLBACK;
