-- Files guests sent are removed from storage once nothing needs them
-- (lib/retention.ts, nightly):
--
--   * An upload row that goes, for any reason (its event or question
--     deleted, or the clean-up below), leaves its storage path here, so
--     the file can be removed after the row is gone. A path stays until
--     storage confirms the removal: a failed night tries again.
--   * A loose upload (held by no registration: never used, replaced,
--     removed from an answer, or its registration deleted) goes after
--     24 hours, unless a checkout still in progress names it: a paid
--     order's answers take their files when the payment is settled.

CREATE TABLE "form_upload_trash" (
  "path" text NOT NULL,
  "removed_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "form_upload_trash_pkey" PRIMARY KEY ("path")
);
-- Only the functions below touch it.
ALTER TABLE "form_upload_trash" ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION app.trash_form_upload() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
AS $$
BEGIN
  INSERT INTO public.form_upload_trash (path) VALUES (OLD.path)
    ON CONFLICT DO NOTHING;
  -- A check cut short may have left the re-encoded image beside the
  -- original (api/form-files/check).
  IF OLD.status = 'pending' THEN
    INSERT INTO public.form_upload_trash (path) VALUES (OLD.path || '.webp')
      ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION app.trash_form_upload() FROM PUBLIC;

CREATE TRIGGER form_uploads_trash AFTER DELETE ON "form_uploads"
  FOR EACH ROW EXECUTE FUNCTION app.trash_form_upload();

-- Deletes up to `batch` loose uploads; their paths go to the trash.
CREATE FUNCTION app.retention_loose_uploads(batch integer) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
AS $$
DECLARE
  n integer;
BEGIN
  WITH loose AS (
    SELECT u.id
      FROM public.form_uploads u
     WHERE u.registration_id IS NULL
       AND u.created_at < now() - interval '24 hours'
       -- A checkout that may still be paid: holding a place, or lapsed
       -- lately (a late payment can still settle).
       AND NOT EXISTS (
         SELECT 1
           FROM public.orders o
           CROSS JOIN LATERAL jsonb_array_elements(o.answers) a
          WHERE o.event_id = u.event_id
            AND (o.status = 'pending'
              OR (o.status = 'expired' AND o.expires_at > now() - interval '3 days'))
            AND a->>'value' = u.id::text
       )
     ORDER BY u.created_at
     LIMIT batch
       FOR UPDATE OF u SKIP LOCKED
  )
  DELETE FROM public.form_uploads f USING loose WHERE f.id = loose.id;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;

-- Paths waiting to be removed from storage, oldest first.
CREATE FUNCTION app.retention_trash(batch integer) RETURNS SETOF text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
AS $$
  SELECT t.path FROM public.form_upload_trash t ORDER BY t.removed_at, t.path LIMIT batch
$$;

-- Storage confirmed these are gone.
CREATE FUNCTION app.retention_trash_done(paths text[]) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
AS $$
DECLARE
  n integer;
BEGIN
  DELETE FROM public.form_upload_trash WHERE path = ANY (paths);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;

REVOKE ALL ON FUNCTION app.retention_loose_uploads(integer),
  app.retention_trash(integer), app.retention_trash_done(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.retention_loose_uploads(integer),
  app.retention_trash(integer), app.retention_trash_done(text[]) TO app_retention;
