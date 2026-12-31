-- Partners and sponsors on an event's public page: the organizer's own tiers
-- (Title, Gold, Community partner …), each with a logo size, and the
-- sponsors in them. Public with the event, written by whoever manages it.

CREATE TABLE "event_sponsor_tiers" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "event_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "size" TEXT NOT NULL DEFAULT 'medium',
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "event_sponsor_tiers_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "event_sponsor_tiers_name"
      CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 40),
    CONSTRAINT "event_sponsor_tiers_size"
      CHECK (size IN ('large', 'medium', 'small')),
    CONSTRAINT "event_sponsor_tiers_position"
      CHECK (position BETWEEN 0 AND 19)
);

CREATE TABLE "event_sponsors" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "event_id" UUID NOT NULL,
    "tier_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "logo_path" TEXT,
    "url" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "event_sponsors_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "event_sponsors_name"
      CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 80),
    -- Only a logo this event's upload route stored, in this event's folder.
    CONSTRAINT "event_sponsors_logo_path"
      CHECK (logo_path ~ ('^events/' || event_id::text || '/sponsor-[0-9a-f-]{36}\.webp$')),
    CONSTRAINT "event_sponsors_url"
      CHECK (length(url) <= 2048 AND url ~ '^https://[^\s]+$'),
    CONSTRAINT "event_sponsors_position"
      CHECK (position BETWEEN 0 AND 199)
);

CREATE UNIQUE INDEX "event_sponsor_tiers_id_event_id_key"
  ON "event_sponsor_tiers"("id", "event_id");
CREATE INDEX "event_sponsor_tiers_event_id_position_idx"
  ON "event_sponsor_tiers"("event_id", "position");
CREATE INDEX "event_sponsors_event_id_position_idx"
  ON "event_sponsors"("event_id", "position");
CREATE INDEX "event_sponsors_tier_id_event_id_idx"
  ON "event_sponsors"("tier_id", "event_id");

ALTER TABLE "event_sponsor_tiers" ADD CONSTRAINT "event_sponsor_tiers_event_id_fkey"
  FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "event_sponsors" ADD CONSTRAINT "event_sponsors_event_id_fkey"
  FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- A sponsor's tier is of the same event; a tier takes its sponsors with it.
ALTER TABLE "event_sponsors" ADD CONSTRAINT "event_sponsors_tier_id_event_id_fkey"
  FOREIGN KEY ("tier_id", "event_id")
  REFERENCES "event_sponsor_tiers"("id", "event_id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "event_sponsor_tiers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "event_sponsors" ENABLE ROW LEVEL SECURITY;

GRANT SELECT, DELETE ON "event_sponsor_tiers", "event_sponsors" TO app_user;
-- Prisma names every column with a default on insert.
GRANT INSERT (id, event_id, name, size, position, created_at)
  ON "event_sponsor_tiers" TO app_user;
GRANT UPDATE (name, size, position) ON "event_sponsor_tiers" TO app_user;
GRANT INSERT (id, event_id, tier_id, name, logo_path, url, position, created_at)
  ON "event_sponsors" TO app_user;
GRANT UPDATE (tier_id, name, logo_path, url, position)
  ON "event_sponsors" TO app_user;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['event_sponsor_tiers', 'event_sponsors'] LOOP
    EXECUTE format(
      'CREATE POLICY %1$s_select ON %1$I FOR SELECT TO app_user
         USING (app.can_see_event(event_id))', t);
    EXECUTE format(
      'CREATE POLICY %1$s_insert ON %1$I FOR INSERT TO app_user
         WITH CHECK (app.manages_event(event_id))', t);
    EXECUTE format(
      'CREATE POLICY %1$s_update ON %1$I FOR UPDATE TO app_user
         USING (app.manages_event(event_id))
         WITH CHECK (app.manages_event(event_id))', t);
    EXECUTE format(
      'CREATE POLICY %1$s_delete ON %1$I FOR DELETE TO app_user
         USING (app.manages_event(event_id))', t);
  END LOOP;
END
$$;

-- Supabase's API roles get nothing, as with every other table: service_role
-- too (20261125120000_close_api_access), whatever the defaults say.
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format(
        'REVOKE ALL ON TABLE public.event_sponsor_tiers, public.event_sponsors
           FROM %I', r);
    END IF;
  END LOOP;
END
$$;
