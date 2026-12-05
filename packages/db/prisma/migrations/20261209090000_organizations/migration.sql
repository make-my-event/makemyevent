-- Organizations: a club, community, institution or company that hosts
-- events under its own name, with a public page at makemyevent.org/{handle}.
--
-- The person who creates one owns it (owner_user_id), as a host owns an
-- event. A team with roles, editing, and hosting events come with their own
-- screens; until then an organization is created and read, nothing more.
--
-- Tables and keys below were generated from schema.prisma; the rules Prisma
-- cannot express (checks, triggers, functions, grants, row-level security)
-- follow them.

-- CreateTable
CREATE TABLE "organizations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "owner_user_id" UUID NOT NULL,
    "handle" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT,
    "city" TEXT,
    "tagline" TEXT,
    "logo_path" TEXT,
    "parent_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "organizations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "organizations_handle_key" ON "organizations"("handle");

-- CreateIndex
CREATE INDEX "organizations_owner_user_id_idx" ON "organizations"("owner_user_id");

-- CreateIndex
CREATE INDEX "organizations_parent_id_idx" ON "organizations"("parent_id");

-- AddForeignKey
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_owner_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "organizations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Reserved handles
--
-- A handle is a top-level address, so it may not be a word the site's own
-- pages use, or will. The same list is RESERVED_HANDLES in
-- packages/core/src/organizations.ts; a test in apps/web fails when a new
-- top-level route is missing from it. Adding a word later takes a migration
-- that replaces this function; rows already holding it are left alone.
-- ---------------------------------------------------------------------------

CREATE FUNCTION app.handle_reserved(handle text) RETURNS boolean
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  SET search_path = pg_catalog
  AS $$
    SELECT handle = ANY (ARRAY[
      'about', 'account', 'api', 'auth', 'compare', 'contact', 'dashboard',
      'event', 'events', 'orders', 'pricing', 'privacy-policy',
      'refund-policy', 'signin', 'social-card', 'terms-of-service',
      'use-cases',
      'admin', 'assets', 'billing', 'blog', 'careers', 'checkout', 'docs',
      'explore', 'help', 'home', 'legal', 'login', 'logout', 'new', 'org',
      'orgs', 'organization', 'organizations', 'payments', 'privacy',
      'search', 'settings', 'signout', 'signup', 'static', 'status',
      'support', 'terms', 'tickets', 'www', 'makemyevent'
    ])
  $$;

-- ---------------------------------------------------------------------------
-- Checks and triggers
-- ---------------------------------------------------------------------------

ALTER TABLE "organizations"
  ADD CONSTRAINT "organizations_handle_shape"
    CHECK (handle ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(handle) BETWEEN 3 AND 30),
  ADD CONSTRAINT "organizations_handle_not_reserved"
    CHECK (NOT app.handle_reserved(handle)),
  ADD CONSTRAINT "organizations_name_length"
    CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 80),
  ADD CONSTRAINT "organizations_kind"
    CHECK (kind IN ('community', 'college_club', 'institution', 'company', 'other')),
  ADD CONSTRAINT "organizations_city_length"
    CHECK (city = btrim(city) AND length(city) BETWEEN 1 AND 80),
  ADD CONSTRAINT "organizations_tagline_length"
    CHECK (tagline = btrim(tagline) AND length(tagline) BETWEEN 1 AND 160),
  -- Only ever a file this server stored, in the organization's own folder.
  ADD CONSTRAINT "organizations_logo_path"
    CHECK (logo_path ~ ('^orgs/' || id::text || '/logo-[0-9a-f-]{36}$')),
  ADD CONSTRAINT "organizations_not_own_parent"
    CHECK (parent_id <> id);

CREATE TRIGGER organizations_stamp_insert
  BEFORE INSERT ON "organizations"
  FOR EACH ROW EXECUTE FUNCTION app.stamp_insert('with_updated_at');

CREATE TRIGGER organizations_touch_updated_at
  BEFORE UPDATE ON "organizations"
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Access
--
-- An organization's page is public, so anyone reads every row. Only the
-- signed-in person can create one, for themselves, under a parent only if
-- they own that too: no one can file their club under a college they don't
-- run. No updates or deletes yet; those come with the settings screen.
-- ---------------------------------------------------------------------------

ALTER TABLE "organizations" ENABLE ROW LEVEL SECURITY;

-- Nothing for Supabase's web API, even where its default grants have come
-- back since 20261125120000_close_api_access. The function is for app_user
-- alone; the handle check runs it as whoever inserts.
DO $$
DECLARE
  api_role text;
BEGIN
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    -- Absent outside Supabase.
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role);
    EXECUTE format('REVOKE ALL ON "organizations" FROM %I', api_role);
  END LOOP;
END
$$;
REVOKE ALL ON FUNCTION app.handle_reserved(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.handle_reserved(text) TO app_user;

GRANT SELECT ON "organizations" TO app_user;
-- created_at and updated_at only because Prisma always sends them; the
-- stamp triggers overwrite them. id, because the logo is stored under it
-- before the row is written.
GRANT INSERT (
  id, owner_user_id, handle, name, kind, city, tagline, logo_path,
  parent_id, created_at, updated_at
) ON "organizations" TO app_user;

CREATE POLICY organizations_select ON "organizations"
  FOR SELECT TO app_user
  USING (true);

CREATE POLICY organizations_insert ON "organizations"
  FOR INSERT TO app_user
  WITH CHECK (
    owner_user_id = app.current_user_id()
    AND (
      parent_id IS NULL
      -- Qualified: a bare parent_id in here would be the parent's own.
      OR EXISTS (
        SELECT 1 FROM "organizations" p
        WHERE p.id = organizations.parent_id
          AND p.owner_user_id = app.current_user_id()
      )
    )
  );

-- ---------------------------------------------------------------------------
-- /dashboard/organizations
--
-- The Create an Organization page is /dashboard/organizations/new, so no
-- event may take "organizations" as its address (an event's dashboard is
-- /dashboard/{slug}), as with organized and attending.
-- ---------------------------------------------------------------------------

ALTER TABLE "events"
  DROP CONSTRAINT "events_slug_not_reserved",
  ADD CONSTRAINT "events_slug_not_reserved"
    CHECK (slug NOT IN ('organized', 'attending', 'organizations'));

CREATE OR REPLACE FUNCTION app.address_available(candidate text, for_event uuid)
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT candidate ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
      AND length(candidate) <= 80
      AND candidate NOT IN ('organized', 'attending', 'organizations')
      AND NOT EXISTS (
        SELECT 1 FROM public.event_addresses a
        WHERE a.slug = candidate AND a.event_id IS DISTINCT FROM for_event
      )
  $$;
