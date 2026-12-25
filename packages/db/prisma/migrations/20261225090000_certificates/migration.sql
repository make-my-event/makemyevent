-- Certificates an event sends its guests after it ends. The organizer
-- uploads their own design (there is no default one), places the guest's
-- details and pictures (signatures, logos, seals) on it, and says which
-- guests get it. An event can have several: Participation, Podium,
-- Volunteer… The issued certificates come with sending, in their own table.
--
-- The layers and the rules are JSON, not tables of their own: each is always
-- read and written whole, and nothing looks one layer or rule up.
-- packages/core's certificateDesign and certificateRules check every field
-- before a write; the checks here hold the outline, so a write that gets
-- past the app still can't break a certificate or point at another event's
-- files.

-- CreateTable
CREATE TABLE "certificates" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "event_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "image_path" TEXT,
    "image_width" INTEGER,
    "image_height" INTEGER,
    "layers" JSONB NOT NULL DEFAULT '[]',
    "match" TEXT NOT NULL DEFAULT 'all',
    "rules" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_id" UUID,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by_id" UUID,

    CONSTRAINT "certificates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "certificates_event_id_idx" ON "certificates"("event_id");

-- CreateIndex
CREATE INDEX "certificates_created_by_id_idx" ON "certificates"("created_by_id");

-- CreateIndex
CREATE INDEX "certificates_updated_by_id_idx" ON "certificates"("updated_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "certificates_id_event_id_key" ON "certificates"("id", "event_id");

-- AddForeignKey
ALTER TABLE "certificates" ADD CONSTRAINT "certificates_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "certificates" ADD CONSTRAINT "certificates_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "certificates" ADD CONSTRAINT "certificates_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- ---------------------------------------------------------------------------
-- What a certificate may hold
-- ---------------------------------------------------------------------------

-- Two certificates of one event never share a name, whatever its case: the
-- name is what guests see in the email's subject.
CREATE UNIQUE INDEX "certificates_event_name_key"
  ON "certificates" ("event_id", lower("name"));

-- The outline of a certificate's layers on a sheet 1600 wide and as tall as
-- the design's shape makes it, with a 24 unit safe area: an array of at most
-- 20 objects, each text, a picture or the verify code; at most one code and
-- four pictures; each inside the safe area; pictures only from this event's
-- own folder; colours as #rrggbb; at most 64 kB in all. A value of the
-- wrong type fails the check rather than slipping through as NULL.
CREATE FUNCTION app.cert_layers_ok(layers jsonb, event uuid, image_width int, image_height int)
  RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog
  AS $$
    WITH sheet AS (
      SELECT CASE WHEN image_width > 0
        THEN round(1600.0 * image_height / image_width) END AS height
    )
    SELECT jsonb_typeof(layers) = 'array'
      AND jsonb_array_length(layers) <= 20
      AND pg_column_size(layers) <= 65536
      AND (jsonb_array_length(layers) = 0 OR image_width IS NOT NULL)
      AND (SELECT count(*) FROM jsonb_array_elements(layers) l
           WHERE l ->> 'kind' = 'qr') <= 1
      AND (SELECT count(*) FROM jsonb_array_elements(layers) l
           WHERE l ->> 'kind' = 'picture') <= 4
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(layers) l, sheet
        WHERE jsonb_typeof(l) IS DISTINCT FROM 'object'
          OR (l ->> 'kind') IS NULL
          OR (l ->> 'kind') NOT IN ('text', 'picture', 'qr')
          OR jsonb_typeof(l -> 'x') IS DISTINCT FROM 'number'
          OR jsonb_typeof(l -> 'y') IS DISTINCT FROM 'number'
          OR (l ->> 'x')::numeric < 24
          OR (l ->> 'y')::numeric < 24
          OR (l ->> 'kind' = 'qr' AND (
                jsonb_typeof(l -> 'size') IS DISTINCT FROM 'number'
                OR (l ->> 'size')::numeric NOT BETWEEN 88 AND 400
                OR (l ->> 'x')::numeric + (l ->> 'size')::numeric > 1576
                OR (l ->> 'y')::numeric + (l ->> 'size')::numeric > sheet.height - 24))
          OR (l ->> 'kind' = 'picture' AND (
                jsonb_typeof(l -> 'width') IS DISTINCT FROM 'number'
                OR jsonb_typeof(l -> 'height') IS DISTINCT FROM 'number'
                OR (l ->> 'x')::numeric + (l ->> 'width')::numeric > 1576
                OR (l ->> 'y')::numeric + (l ->> 'height')::numeric > sheet.height - 24
                OR coalesce(l ->> 'path', '') !~ ('^events/' || event::text
                  || '/cert-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.webp$')))
          OR (l ->> 'kind' = 'text' AND (
                jsonb_typeof(l -> 'width') IS DISTINCT FROM 'number'
                OR jsonb_typeof(l -> 'size') IS DISTINCT FROM 'number'
                OR jsonb_typeof(l -> 'lines') IS DISTINCT FROM 'number'
                OR (l ->> 'size')::numeric NOT BETWEEN 10 AND 200
                OR (l ->> 'lines')::numeric NOT BETWEEN 1 AND 3
                OR (l ->> 'x')::numeric + (l ->> 'width')::numeric > 1576
                OR (l ->> 'y')::numeric
                   + ceil((l ->> 'size')::numeric * 1.2 * (l ->> 'lines')::numeric)
                   > sheet.height - 24
                OR coalesce(l ->> 'colour', '') !~ '^#[0-9a-f]{6}$'
                OR length(coalesce(l -> 'source' ->> 'text', '')) > 120))
      )
  $$;

-- The outline of the rules: an array of at most 10 objects of a known type,
-- at most 64 kB in all (500 hand-picked guests fit).
CREATE FUNCTION app.cert_rules_ok(rules jsonb) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog
  AS $$
    SELECT jsonb_typeof(rules) = 'array'
      AND jsonb_array_length(rules) <= 10
      AND pg_column_size(rules) <= 65536
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(rules) r
        WHERE jsonb_typeof(r) IS DISTINCT FROM 'object'
          OR (r ->> 'type') IS NULL
          OR (r ->> 'type') NOT IN ('check_in', 'ticket', 'answer', 'team', 'picked'))
  $$;

REVOKE ALL ON FUNCTION app.cert_layers_ok(jsonb, uuid, int, int) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.cert_rules_ok(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.cert_layers_ok(jsonb, uuid, int, int), app.cert_rules_ok(jsonb)
  TO app_user;

ALTER TABLE "certificates"
  ADD CONSTRAINT "certificates_name_length" CHECK (
    name = btrim(name) AND char_length(name) BETWEEN 1 AND 60),
  -- The design comes whole: its picture and that picture's size, or none.
  ADD CONSTRAINT "certificates_image_whole" CHECK (
    (image_path IS NULL) = (image_width IS NULL)
    AND (image_path IS NULL) = (image_height IS NULL)),
  ADD CONSTRAINT "certificates_image_size" CHECK (
    image_width IS NULL OR (
      image_width BETWEEN 300 AND 12000 AND image_height BETWEEN 300 AND 12000
      AND image_height <= 4 * image_width AND image_width <= 4 * image_height)),
  -- Only a file in this event's own folder, named as the server names it.
  ADD CONSTRAINT "certificates_image_path_own" CHECK (
    image_path IS NULL OR image_path ~ ('^events/' || event_id::text
      || '/cert-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.webp$')),
  ADD CONSTRAINT "certificates_layers_ok" CHECK (
    app.cert_layers_ok(layers, event_id, image_width, image_height)),
  ADD CONSTRAINT "certificates_match_known" CHECK (match IN ('all', 'any')),
  ADD CONSTRAINT "certificates_rules_ok" CHECK (app.cert_rules_ok(rules));

-- Who made it and who changed it last, and when, from the database: never
-- from what was sent.
CREATE FUNCTION app.stamp_certificate() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.created_at := now();
    NEW.created_by_id := app.current_user_id();
  ELSE
    NEW.created_at := OLD.created_at;
    NEW.created_by_id := OLD.created_by_id;
  END IF;
  NEW.updated_at := now();
  NEW.updated_by_id := app.current_user_id();
  RETURN NEW;
END
$$;

CREATE TRIGGER certificates_stamp
  BEFORE INSERT OR UPDATE ON "certificates"
  FOR EACH ROW EXECUTE FUNCTION app.stamp_certificate();

REVOKE ALL ON FUNCTION app.stamp_certificate() FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- Who may do what
--
-- Certificates are the organizer's work (Post Event, sections.ts): those who
-- manage the event (owner, admin, organizer, at the second step) read and
-- change them. Volunteers don't see them. Guests never read the table:
-- their certificate is drawn on the server.
-- ---------------------------------------------------------------------------

ALTER TABLE "certificates" ENABLE ROW LEVEL SECURITY;

GRANT SELECT, DELETE ON "certificates" TO app_user;
-- Prisma names every column with a default on insert.
GRANT INSERT (event_id, name, image_path, image_width, image_height, layers,
              match, rules, created_at, updated_at)
  ON "certificates" TO app_user;
GRANT UPDATE (name, image_path, image_width, image_height, layers, match,
              rules, updated_at)
  ON "certificates" TO app_user;

CREATE POLICY certificates_select ON "certificates"
  FOR SELECT TO app_user
  USING (app.manages_event(event_id));

CREATE POLICY certificates_insert ON "certificates"
  FOR INSERT TO app_user
  WITH CHECK (app.manages_event(event_id));

CREATE POLICY certificates_update ON "certificates"
  FOR UPDATE TO app_user
  USING (app.manages_event(event_id))
  WITH CHECK (app.manages_event(event_id));

CREATE POLICY certificates_delete ON "certificates"
  FOR DELETE TO app_user
  USING (app.manages_event(event_id));

-- Supabase's API roles get nothing, as with every other table.
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.certificates FROM %I', r);
    END IF;
  END LOOP;
END
$$;
