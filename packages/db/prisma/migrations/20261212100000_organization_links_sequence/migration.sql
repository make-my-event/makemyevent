-- organization_links' id is an identity column, and its sequence was left
-- with Supabase's default grants to the API roles (the table's were taken
-- away; the sequence's were not). app_user needs none: an identity column
-- draws its own values.
DO $$
DECLARE
  api_role text;
BEGIN
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role);
    EXECUTE format('REVOKE ALL ON SEQUENCE organization_links_id_seq FROM %I', api_role);
  END LOOP;
END
$$;
