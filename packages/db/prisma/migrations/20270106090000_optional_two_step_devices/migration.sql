-- Two-step sign-in becomes each person's choice, and people can see and end
-- the sessions signed in to their account.
--
-- 1. Optional two-step.
--
-- Until now an owner, admin or organizer had their role only in a session
-- that passed a second step (20261126120000). Now it is enforced only for
-- someone who has turned it on: their role needs a two-step session, as
-- before. Someone without an authenticator has their role at once.
--
-- The server says which, per transaction, in app.has_authenticator, next to
-- app.user_id and app.aal and on the same trust. It takes the answer from
-- the database itself (app.session_state, 20270105090000), when it checks
-- the session. Anything but 'false' counts as having one, so code that
-- forgets to say gets the strict rule, never the lenient one.
--
-- The policies all ask app.has_two_step(); its name stays, its meaning is
-- now "this session meets the person's own two-step setting".
CREATE OR REPLACE FUNCTION app.has_two_step() RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog
  AS $$
    SELECT coalesce(current_setting('app.aal', true) = 'aal2', false)
        OR coalesce(current_setting('app.has_authenticator', true) = 'false', false)
  $$;

-- 2. Signed-in devices.
--
-- The signed-in person's own sessions, as Supabase records them: when each
-- signed in, when it was last used, and the browser and address it said it
-- came from. Nobody else's, and nothing else from those records.
-- PL/pgSQL, so a plain Postgres without Supabase's auth schema (CI) can
-- still apply this.
CREATE FUNCTION app.my_sessions()
  RETURNS TABLE (id uuid, signed_in_at timestamptz, active_at timestamptz,
                 user_agent text, ip text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
DECLARE
  me uuid := app.current_user_id();
BEGIN
  IF me IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT s.id, s.created_at,
           greatest(s.created_at, s.updated_at, s.refreshed_at),
           s.user_agent, host(s.ip)
    FROM auth.sessions s
    WHERE s.user_id = me
      AND (s.not_after IS NULL OR s.not_after > now())
    ORDER BY 3 DESC
    LIMIT 50;
END
$$;

-- Ends one of the signed-in person's own sessions: Supabase's record goes,
-- and its refresh tokens with it (they cascade), so that device can neither
-- refresh nor pass the session check on its next request. False when there
-- is no such session of theirs.
CREATE FUNCTION app.end_my_session(p_session uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
DECLARE
  me uuid := app.current_user_id();
  n integer;
BEGIN
  IF me IS NULL OR p_session IS NULL THEN
    RETURN false;
  END IF;
  DELETE FROM auth.sessions s WHERE s.id = p_session AND s.user_id = me;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n > 0;
END
$$;

REVOKE ALL ON FUNCTION app.my_sessions() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.end_my_session(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_sessions() TO app_user;
GRANT EXECUTE ON FUNCTION app.end_my_session(uuid) TO app_user;

DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION app.my_sessions() FROM %I', r);
      EXECUTE format('REVOKE ALL ON FUNCTION app.end_my_session(uuid) FROM %I', r);
    END IF;
  END LOOP;
END
$$;
