-- Session check (20270105090000_session_state): app.session_state answers
-- only for the person in app.user_id: their session must exist, be within
-- its time limit, and belong to an account neither banned nor deleted; it
-- also says whether they have a verified authenticator. Supabase's API
-- roles cannot call it, and app_user cannot read the auth tables itself.
-- Rolled back.
BEGIN;

-- A plain Postgres (CI) has no Supabase auth schema: stand-ins with the
-- columns the function reads, inside this transaction only.
DO $$
BEGIN
  IF to_regclass('auth.sessions') IS NULL THEN
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE TABLE auth.users (
      id uuid PRIMARY KEY, email text, banned_until timestamptz,
      deleted_at timestamptz);
    CREATE TABLE auth.sessions (
      id uuid PRIMARY KEY, user_id uuid NOT NULL, not_after timestamptz);
    CREATE TABLE auth.mfa_factors (
      id uuid PRIMARY KEY, user_id uuid NOT NULL, factor_type text NOT NULL,
      status text NOT NULL, created_at timestamptz NOT NULL,
      updated_at timestamptz NOT NULL);
  END IF;
END
$$;

-- Asha (e1): two sessions, one live, one past its time limit; a verified
-- authenticator. Ben (e2): banned, live session. Cara (e3): deleted.
-- Dev (e4): an authenticator not yet verified.
INSERT INTO auth.users (id, email) VALUES
  ('aaaaaaaa-0000-4000-8000-0000000000e1', 'state-asha@test.local'),
  ('aaaaaaaa-0000-4000-8000-0000000000e2', 'state-ben@test.local'),
  ('aaaaaaaa-0000-4000-8000-0000000000e3', 'state-cara@test.local'),
  ('aaaaaaaa-0000-4000-8000-0000000000e4', 'state-dev@test.local');
UPDATE auth.users SET banned_until = now() + interval '1 day'
  WHERE id = 'aaaaaaaa-0000-4000-8000-0000000000e2';
UPDATE auth.users SET deleted_at = now()
  WHERE id = 'aaaaaaaa-0000-4000-8000-0000000000e3';
INSERT INTO auth.sessions (id, user_id, not_after) VALUES
  ('eeeeeeee-0000-4000-8000-0000000000e1', 'aaaaaaaa-0000-4000-8000-0000000000e1', NULL),
  ('eeeeeeee-0000-4000-8000-0000000000e2', 'aaaaaaaa-0000-4000-8000-0000000000e1', now() - interval '1 minute'),
  ('eeeeeeee-0000-4000-8000-0000000000e3', 'aaaaaaaa-0000-4000-8000-0000000000e2', NULL),
  ('eeeeeeee-0000-4000-8000-0000000000e4', 'aaaaaaaa-0000-4000-8000-0000000000e3', NULL),
  ('eeeeeeee-0000-4000-8000-0000000000e5', 'aaaaaaaa-0000-4000-8000-0000000000e4', NULL);
INSERT INTO auth.mfa_factors (id, user_id, factor_type, status, created_at, updated_at) VALUES
  ('ffffffff-0000-4000-8000-0000000000e1', 'aaaaaaaa-0000-4000-8000-0000000000e1', 'totp', 'verified', now(), now()),
  ('ffffffff-0000-4000-8000-0000000000e4', 'aaaaaaaa-0000-4000-8000-0000000000e4', 'totp', 'unverified', now(), now());

CREATE FUNCTION pg_temp.expect(what text, got text, wanted text) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  IF got IS DISTINCT FROM wanted THEN
    RAISE EXCEPTION '%: got %, wanted %', what, got, wanted;
  END IF;
END
$$;

-- What app_user hears for a person and a session.
CREATE FUNCTION pg_temp.state(person text, session uuid) RETURNS text
  LANGUAGE plpgsql AS $$
DECLARE
  answer text;
BEGIN
  PERFORM set_config('app.user_id', coalesce(person, ''), true);
  SET LOCAL ROLE app_user;
  SELECT alive || '/' || has_authenticator INTO answer
    FROM app.session_state(session);
  RESET ROLE;
  RETURN answer;
END
$$;

SELECT pg_temp.expect('live session, authenticator',
  pg_temp.state('aaaaaaaa-0000-4000-8000-0000000000e1', 'eeeeeeee-0000-4000-8000-0000000000e1'),
  'true/true');
SELECT pg_temp.expect('past its time limit',
  pg_temp.state('aaaaaaaa-0000-4000-8000-0000000000e1', 'eeeeeeee-0000-4000-8000-0000000000e2'),
  'false/true');
SELECT pg_temp.expect('a session that does not exist (signed out)',
  pg_temp.state('aaaaaaaa-0000-4000-8000-0000000000e1', 'eeeeeeee-0000-4000-8000-0000000000ff'),
  'false/true');
SELECT pg_temp.expect('someone else''s session',
  pg_temp.state('aaaaaaaa-0000-4000-8000-0000000000e4', 'eeeeeeee-0000-4000-8000-0000000000e1'),
  'false/false');
SELECT pg_temp.expect('banned',
  pg_temp.state('aaaaaaaa-0000-4000-8000-0000000000e2', 'eeeeeeee-0000-4000-8000-0000000000e3'),
  'false/false');
SELECT pg_temp.expect('deleted',
  pg_temp.state('aaaaaaaa-0000-4000-8000-0000000000e3', 'eeeeeeee-0000-4000-8000-0000000000e4'),
  'false/false');
SELECT pg_temp.expect('authenticator not verified',
  pg_temp.state('aaaaaaaa-0000-4000-8000-0000000000e4', 'eeeeeeee-0000-4000-8000-0000000000e5'),
  'true/false');
SELECT pg_temp.expect('nobody signed in',
  pg_temp.state(NULL, 'eeeeeeee-0000-4000-8000-0000000000e1'),
  'false/false');
SELECT pg_temp.expect('no session given',
  pg_temp.state('aaaaaaaa-0000-4000-8000-0000000000e1', NULL),
  'false/false');

-- A ban that has run out lets them back.
UPDATE auth.users SET banned_until = now() - interval '1 minute'
  WHERE id = 'aaaaaaaa-0000-4000-8000-0000000000e2';
SELECT pg_temp.expect('ban over',
  pg_temp.state('aaaaaaaa-0000-4000-8000-0000000000e2', 'eeeeeeee-0000-4000-8000-0000000000e3'),
  'true/false');

-- app_user cannot read the auth tables itself.
SELECT pg_temp.expect('app_user reads auth.sessions',
  has_table_privilege('app_user', 'auth.sessions', 'SELECT')::text, 'false');

-- Only app_user may call it: not PUBLIC, not Supabase's API roles.
SELECT pg_temp.expect('PUBLIC can call',
  EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
          WHERE p.oid = 'app.session_state(uuid)'::regprocedure AND a.grantee = 0)::text,
  'false');
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r)
       AND has_function_privilege(r, 'app.session_state(uuid)', 'EXECUTE') THEN
      RAISE EXCEPTION '% can call app.session_state', r;
    END IF;
  END LOOP;
END
$$;
SELECT pg_temp.expect('app_user can call',
  has_function_privilege('app_user', 'app.session_state(uuid)', 'EXECUTE')::text, 'true');

ROLLBACK;
\echo session-state: OK
