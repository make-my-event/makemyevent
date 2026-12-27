-- Optional two-step (20270106090000_optional_two_step_devices): an owner,
-- admin or organizer has their role at once if they have no authenticator,
-- and only in a two-step session if they do. The server says which in
-- app.has_authenticator; anything but 'false', unset included, is the
-- strict rule. Rolled back.
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-0000000007a1', 'opt-host@test.local', 'Host'),
  ('aaaaaaaa-0000-4000-8000-0000000007a2', 'opt-stranger@test.local', 'Stranger');
INSERT INTO events (id, host_user_id, slug, title, online_url) VALUES
  ('bbbbbbbb-0000-4000-8000-0000000007a1', 'aaaaaaaa-0000-4000-8000-0000000007a1',
   'optional-two-step', 'Optional', 'https://meet.test/x');
INSERT INTO ticket_types (id, event_id, name) VALUES
  ('cccccccc-0000-4000-8000-0000000007a1', 'bbbbbbbb-0000-4000-8000-0000000007a1', 'Pass');
-- A guest, so the event is no longer a private draft.
INSERT INTO registrations (id, event_id, ticket_type_id, attendee_name, attendee_email, source, status) VALUES
  ('dddddddd-0000-4000-8000-0000000007a1', 'bbbbbbbb-0000-4000-8000-0000000007a1',
   'cccccccc-0000-4000-8000-0000000007a1', 'G', 'opt-guest@test.local', 'invite', 'confirmed');

CREATE FUNCTION pg_temp.expect(what text, got text, wanted text) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  IF got IS DISTINCT FROM wanted THEN
    RAISE EXCEPTION '%: got %, wanted %', what, got, wanted;
  END IF;
END
$$;

-- How many of the event's guests this person sees, at this level, with
-- this answer on an authenticator (NULL: the server did not say).
CREATE FUNCTION pg_temp.guests_seen(who text, aal text, has_authenticator text)
  RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  n bigint;
BEGIN
  PERFORM set_config('app.user_id', who, true),
          set_config('app.aal', aal, true),
          set_config('app.has_authenticator', coalesce(has_authenticator, ''), true);
  SET LOCAL ROLE app_user;
  SELECT count(*) INTO n FROM registrations
    WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000007a1';
  RESET ROLE;
  RETURN n::text;
END
$$;

SELECT pg_temp.expect('no authenticator, no code: their role',
  pg_temp.guests_seen('aaaaaaaa-0000-4000-8000-0000000007a1', 'aal1', 'false'), '1');
SELECT pg_temp.expect('an authenticator, no code: no role',
  pg_temp.guests_seen('aaaaaaaa-0000-4000-8000-0000000007a1', 'aal1', 'true'), '0');
SELECT pg_temp.expect('server did not say: the strict rule',
  pg_temp.guests_seen('aaaaaaaa-0000-4000-8000-0000000007a1', 'aal1', NULL), '0');
SELECT pg_temp.expect('anything else: the strict rule',
  pg_temp.guests_seen('aaaaaaaa-0000-4000-8000-0000000007a1', 'aal1', 'no'), '0');
SELECT pg_temp.expect('an authenticator and its code: their role',
  pg_temp.guests_seen('aaaaaaaa-0000-4000-8000-0000000007a1', 'aal2', 'true'), '1');
-- It only relaxes a role someone has: a stranger gets nothing either way.
SELECT pg_temp.expect('a stranger without an authenticator',
  pg_temp.guests_seen('aaaaaaaa-0000-4000-8000-0000000007a2', 'aal1', 'false'), '0');

ROLLBACK;
\echo optional-two-step: OK
