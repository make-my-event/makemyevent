-- Signed-in devices (20270106090000_optional_two_step_devices):
-- app.my_sessions lists only the signed-in person's live sessions, and
-- app.end_my_session ends only one of theirs. Supabase's API roles cannot
-- call either. Rolled back.
BEGIN;

-- A plain Postgres (CI) has no Supabase auth schema: stand-ins with the
-- columns these read, inside this transaction only.
DO $$
BEGIN
  IF to_regclass('auth.sessions') IS NULL THEN
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE TABLE auth.sessions (
      id uuid PRIMARY KEY, user_id uuid NOT NULL, created_at timestamptz,
      updated_at timestamptz, refreshed_at timestamp, not_after timestamptz,
      user_agent text, ip inet);
  END IF;
  IF to_regclass('auth.users') IS NULL THEN
    CREATE TABLE auth.users (id uuid PRIMARY KEY, email text);
  END IF;
END
$$;

INSERT INTO auth.users (id, email) VALUES
  ('aaaaaaaa-0000-4000-8000-0000000007b1', 'dev-asha@test.local'),
  ('aaaaaaaa-0000-4000-8000-0000000007b2', 'dev-ben@test.local');
-- Asha: a laptop, a phone, and one past its time limit. Ben: one.
INSERT INTO auth.sessions (id, user_id, created_at, updated_at, not_after, user_agent, ip) VALUES
  ('eeeeeeee-0000-4000-8000-0000000007b1', 'aaaaaaaa-0000-4000-8000-0000000007b1', now() - interval '3 days', now() - interval '1 hour', NULL, 'laptop', '49.37.10.20'),
  ('eeeeeeee-0000-4000-8000-0000000007b2', 'aaaaaaaa-0000-4000-8000-0000000007b1', now() - interval '1 day', now(), NULL, 'phone', '103.21.5.6'),
  ('eeeeeeee-0000-4000-8000-0000000007b3', 'aaaaaaaa-0000-4000-8000-0000000007b1', now() - interval '40 days', now() - interval '35 days', now() - interval '1 day', 'old', '1.2.3.4'),
  ('eeeeeeee-0000-4000-8000-0000000007b4', 'aaaaaaaa-0000-4000-8000-0000000007b2', now(), now(), NULL, 'bens', '5.6.7.8');

CREATE FUNCTION pg_temp.expect(what text, got text, wanted text) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  IF got IS DISTINCT FROM wanted THEN
    RAISE EXCEPTION '%: got %, wanted %', what, got, wanted;
  END IF;
END
$$;

-- What app_user hears, as this person.
CREATE FUNCTION pg_temp.seen(who text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  answer text;
BEGIN
  PERFORM set_config('app.user_id', coalesce(who, ''), true);
  SET LOCAL ROLE app_user;
  SELECT string_agg(user_agent || '@' || ip, ',' ORDER BY active_at DESC) INTO answer
    FROM app.my_sessions();
  RESET ROLE;
  RETURN answer;
END
$$;

CREATE FUNCTION pg_temp.ends(who text, session uuid) RETURNS text
  LANGUAGE plpgsql AS $$
DECLARE
  answer boolean;
BEGIN
  PERFORM set_config('app.user_id', coalesce(who, ''), true);
  SET LOCAL ROLE app_user;
  answer := app.end_my_session(session);
  RESET ROLE;
  RETURN answer::text;
END
$$;

SELECT pg_temp.expect('own live sessions, latest first',
  pg_temp.seen('aaaaaaaa-0000-4000-8000-0000000007b1'),
  'phone@103.21.5.6,laptop@49.37.10.20');
SELECT pg_temp.expect('nobody signed in', coalesce(pg_temp.seen(NULL), 'none'), 'none');

SELECT pg_temp.expect('end someone else''s',
  pg_temp.ends('aaaaaaaa-0000-4000-8000-0000000007b2', 'eeeeeeee-0000-4000-8000-0000000007b1'), 'false');
SELECT pg_temp.expect('still there', count(*)::text, '1')
  FROM auth.sessions WHERE id = 'eeeeeeee-0000-4000-8000-0000000007b1';
SELECT pg_temp.expect('end a session that is not there',
  pg_temp.ends('aaaaaaaa-0000-4000-8000-0000000007b1', 'eeeeeeee-0000-4000-8000-0000000007ff'), 'false');
SELECT pg_temp.expect('end own laptop',
  pg_temp.ends('aaaaaaaa-0000-4000-8000-0000000007b1', 'eeeeeeee-0000-4000-8000-0000000007b1'), 'true');
SELECT pg_temp.expect('laptop gone', pg_temp.seen('aaaaaaaa-0000-4000-8000-0000000007b1'),
  'phone@103.21.5.6');
SELECT pg_temp.expect('nobody ends anything',
  pg_temp.ends(NULL, 'eeeeeeee-0000-4000-8000-0000000007b2'), 'false');

-- Only app_user may call them: not PUBLIC, not Supabase's API roles.
DO $$
DECLARE
  r text;
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['app.my_sessions()', 'app.end_my_session(uuid)'] LOOP
    IF NOT has_function_privilege('app_user', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'app_user cannot call %', f;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
               WHERE p.oid = f::regprocedure AND a.grantee = 0) THEN
      RAISE EXCEPTION 'PUBLIC can call %', f;
    END IF;
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r)
         AND has_function_privilege(r, f, 'EXECUTE') THEN
        RAISE EXCEPTION '% can call %', r, f;
      END IF;
    END LOOP;
  END LOOP;
END
$$;

ROLLBACK;
\echo my-sessions: OK
