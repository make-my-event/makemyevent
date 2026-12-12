-- Event team changes (20261219090000_event_team_audit): adding a member,
-- changing their role and removing them are each in the audit log, naming
-- who did it, whoever writes. Rolled back.
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-0000000000f1', 'eta-owner@test.local', 'Owner'),
  ('aaaaaaaa-0000-4000-8000-0000000000f2', 'eta-admin@test.local', 'Admin');
INSERT INTO events (id, host_user_id, slug, title) VALUES
  ('bbbbbbbb-0000-4000-8000-0000000000f1', 'aaaaaaaa-0000-4000-8000-0000000000f1',
   'eta-check-event', 'Team audit');

CREATE FUNCTION pg_temp.expect(what text, got text, wanted text) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  IF got IS DISTINCT FROM wanted THEN
    RAISE EXCEPTION '%: got %, wanted %', what, got, wanted;
  END IF;
END
$$;

-- The owner, at the second step, adds an admin and a volunteer.
SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-0000000000f1', true),
       set_config('app.aal', 'aal2', true);
SET LOCAL ROLE app_user;

INSERT INTO event_members (event_id, email, display_name, role, invited_by_id)
VALUES
  ('bbbbbbbb-0000-4000-8000-0000000000f1', 'eta-admin@test.local',
   'eta-admin@test.local', 'admin', 'aaaaaaaa-0000-4000-8000-0000000000f1'),
  ('bbbbbbbb-0000-4000-8000-0000000000f1', 'eta-door@test.local',
   'eta-door@test.local', 'volunteer', 'aaaaaaaa-0000-4000-8000-0000000000f1');

-- The owner changes a role, then removes the volunteer.
UPDATE event_members SET role = 'organizer' WHERE email = 'eta-door@test.local';
-- A save that leaves the role alone is no entry.
UPDATE event_members SET role = 'organizer' WHERE email = 'eta-door@test.local';
DELETE FROM event_members WHERE email = 'eta-door@test.local';

RESET ROLE;

SELECT pg_temp.expect('adds, the role change and the removal',
  (SELECT string_agg(action, ',' ORDER BY id) FROM audit_log
    WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000f1'
      AND action LIKE 'event_member.%'),
  'event_member.add,event_member.add,event_member.role,event_member.remove');
SELECT pg_temp.expect('the role change says from and to',
  (SELECT details->>'from' || '>' || (details->>'to') FROM audit_log
    WHERE action = 'event_member.role'
      AND event_id = 'bbbbbbbb-0000-4000-8000-0000000000f1'),
  'volunteer>organizer');
SELECT pg_temp.expect('entries name who did it',
  (SELECT string_agg(DISTINCT actor_id::text, ',') FROM audit_log
    WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000f1'
      AND action LIKE 'event_member.%'),
  'aaaaaaaa-0000-4000-8000-0000000000f1');

-- A member who leaves is recorded as leaving.
UPDATE event_members SET user_id = 'aaaaaaaa-0000-4000-8000-0000000000f2',
  joined_at = now() WHERE email = 'eta-admin@test.local';
SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-0000000000f2', true);
SET LOCAL ROLE app_user;
DELETE FROM event_members WHERE email = 'eta-admin@test.local';
RESET ROLE;
SELECT pg_temp.expect('leaving',
  (SELECT action FROM audit_log
    WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000f1'
    ORDER BY id DESC LIMIT 1),
  'event_member.leave');

-- A draft with a team change can still be deleted; the entries stay, with
-- the delete as one more, and nothing for each member it takes.
INSERT INTO event_members (event_id, email, display_name, role) VALUES
  ('bbbbbbbb-0000-4000-8000-0000000000f1', 'eta-late@test.local',
   'eta-late@test.local', 'organizer');
SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-0000000000f1', true);
SET LOCAL ROLE app_user;
DELETE FROM events WHERE id = 'bbbbbbbb-0000-4000-8000-0000000000f1';
RESET ROLE;
SELECT pg_temp.expect('the draft is gone',
  (SELECT count(*)::text FROM events
    WHERE id = 'bbbbbbbb-0000-4000-8000-0000000000f1'), '0');
SELECT pg_temp.expect('entries kept, ending with the delete',
  (SELECT string_agg(action, ',' ORDER BY id) FROM audit_log
    WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000f1'),
  'event_member.add,event_member.add,event_member.role,event_member.remove,'
  || 'event_member.leave,event_member.add,event.delete');
SELECT pg_temp.expect('the delete names who',
  (SELECT actor_id::text FROM audit_log
    WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000f1'
      AND action = 'event.delete'),
  'aaaaaaaa-0000-4000-8000-0000000000f1');

-- A published event still cannot be deleted.
INSERT INTO events (id, host_user_id, slug, title, time_zone, starts_at, ends_at,
  venue_name) VALUES
  ('bbbbbbbb-0000-4000-8000-0000000000f2', 'aaaaaaaa-0000-4000-8000-0000000000f1',
   'eta-check-live', 'Live', 'Asia/Kolkata', now() + interval '1 day',
   now() + interval '2 days', 'Hall');
UPDATE events SET status = 'published', currency = 'INR'
  WHERE id = 'bbbbbbbb-0000-4000-8000-0000000000f2';
SET LOCAL ROLE app_user;
DELETE FROM events WHERE id = 'bbbbbbbb-0000-4000-8000-0000000000f2';
RESET ROLE;
SELECT pg_temp.expect('published stays',
  (SELECT count(*)::text FROM events
    WHERE id = 'bbbbbbbb-0000-4000-8000-0000000000f2'), '1');

ROLLBACK;
