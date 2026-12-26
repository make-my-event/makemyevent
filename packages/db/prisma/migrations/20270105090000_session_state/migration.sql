-- Whether the signed-in person's session is still alive, asked of the
-- database instead of Supabase's Auth server on every page.
--
-- The server first checks the sign-in token itself (signature and expiry,
-- with Supabase's public key) and sets app.user_id to the person it names.
-- This answers only for that person: their session still exists (signing
-- out, or ending it from another device, deletes it) and its time limit has
-- not passed, the account is neither banned nor deleted, and whether they
-- have a verified authenticator for the second step. Nothing else leaves.
--
-- PL/pgSQL, so the body is read only when it runs: a plain Postgres without
-- Supabase's auth schema (CI) can still apply this.
CREATE FUNCTION app.session_state(p_session uuid)
  RETURNS TABLE (alive boolean, has_authenticator boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
DECLARE
  me uuid := app.current_user_id();
BEGIN
  IF me IS NULL OR p_session IS NULL THEN
    RETURN QUERY SELECT false, false;
    RETURN;
  END IF;
  RETURN QUERY SELECT
    EXISTS (
      SELECT 1
      FROM auth.sessions s
      JOIN auth.users u ON u.id = s.user_id
      WHERE s.id = p_session
        AND s.user_id = me
        AND (s.not_after IS NULL OR s.not_after > now())
        AND u.deleted_at IS NULL
        AND (u.banned_until IS NULL OR u.banned_until <= now())
    ),
    EXISTS (
      SELECT 1
      FROM auth.mfa_factors f
      WHERE f.user_id = me
        AND f.factor_type::text = 'totp'
        AND f.status::text = 'verified'
    );
END
$$;

REVOKE ALL ON FUNCTION app.session_state(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.session_state(uuid) TO app_user;

-- Supabase's API roles get nothing (its default grants functions to them).
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION app.session_state(uuid) FROM %I', r);
    END IF;
  END LOOP;
END
$$;
