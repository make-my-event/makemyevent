-- Closes Supabase's web API roles out again (as 20261125120000_close_api_access).
--
-- Supabase can put its default grants back on schema public: on the dev
-- project they had returned, and the two tables made since
-- (org_mail_servers, ticket_transfers) were granted to anon, authenticated
-- and service_role. Row-level security still held them back, but nothing
-- here is meant for those roles at all. The same revokes, once more; they
-- change nothing where they are already in force. The deploy workflow's
-- api-access check finds it if it happens again.

DO $$
DECLARE
  api_role text;
BEGIN
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role);
    EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', api_role);
    EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', api_role);
    EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM %I', api_role);
    EXECUTE format('REVOKE ALL ON SCHEMA app FROM %I', api_role);
    EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', api_role);
    EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', api_role);
    EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM %I', api_role);
  END LOOP;
END
$$;
