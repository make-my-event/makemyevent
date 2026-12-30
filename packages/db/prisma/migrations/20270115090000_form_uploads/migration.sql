-- Files guests upload to a form's file question.
--
-- The file itself lives in the private "form-files" storage bucket at
-- `path`; this row is what the database knows of it. A row starts
-- 'pending' when our server hands out a one-time upload address, and turns
-- 'ready' only after the server has read the stored file back and checked
-- its bytes. Registering attaches a ready row to the registration, once.
-- Rows never attached are cleared with their files after a day; a deleted
-- registration lets go of its files (registration_id back to null) and they
-- go the same way. Deleting the event or the question takes the rows along.
--
-- Guests may register without signing in, so nobody writes this table
-- directly: the two functions below do, each checking the event and the
-- question. The team that manages the event (owner, admins, organizers)
-- reads its rows; volunteers do not.

CREATE TABLE "form_uploads" (
  "id"              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "event_id"        UUID NOT NULL REFERENCES "events" ("id") ON DELETE CASCADE,
  "field_id"        UUID NOT NULL REFERENCES "form_fields" ("id") ON DELETE CASCADE,
  -- Set when registering; the attaching function keeps it to this event.
  "registration_id" UUID REFERENCES "registrations" ("id") ON DELETE SET NULL,
  "path"            TEXT NOT NULL UNIQUE,
  "name"            TEXT NOT NULL CHECK (char_length("name") BETWEEN 1 AND 200),
  "type"            TEXT NOT NULL CHECK ("type" IN ('pdf', 'image')),
  "bytes"           INTEGER NOT NULL CHECK ("bytes" BETWEEN 1 AND 10485760),
  "status"          TEXT NOT NULL DEFAULT 'pending' CHECK ("status" IN ('pending', 'ready')),
  "created_at"      TIMESTAMPTZ NOT NULL DEFAULT now(),
  "attached_at"     TIMESTAMPTZ,
  -- Only a checked file is attached, and an attached one says when.
  CONSTRAINT "form_uploads_attached"
    CHECK (("registration_id" IS NULL) OR ("status" = 'ready' AND "attached_at" IS NOT NULL))
);

CREATE INDEX "form_uploads_event_id_idx" ON "form_uploads" ("event_id");
CREATE INDEX "form_uploads_field_id_idx" ON "form_uploads" ("field_id");
CREATE INDEX "form_uploads_registration_id_idx" ON "form_uploads" ("registration_id");
-- The cleanup looks for rows nobody holds, oldest first.
CREATE INDEX "form_uploads_loose_idx" ON "form_uploads" ("created_at")
  WHERE "registration_id" IS NULL;

ALTER TABLE "form_uploads" ENABLE ROW LEVEL SECURITY;

GRANT SELECT ON "form_uploads" TO app_user;
CREATE POLICY form_uploads_select ON "form_uploads"
  FOR SELECT TO app_user USING (app.manages_event(event_id));

-- Asks for a place to put one file. The event must be taking registrations
-- (or the person manages it, to replace a guest's file), and the question
-- must be a live file question of that event that accepts this type at
-- this size. Returns the new row's id and the storage path to upload to.
CREATE FUNCTION app.start_form_upload(
  p_event uuid, p_field uuid, p_name text, p_type text, p_bytes integer
) RETURNS TABLE (upload_id uuid, upload_path text)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
AS $$
DECLARE
  ev public.events%ROWTYPE;
  f public.form_fields%ROWTYPE;
  name_clean text := btrim(coalesce(p_name, ''));
  limit_mb numeric;
  new_id uuid := gen_random_uuid();
BEGIN
  IF name_clean = '' OR p_type IS NULL OR p_bytes IS NULL OR p_bytes < 1 THEN
    RAISE EXCEPTION 'upload: bad input' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO ev FROM public.events e WHERE e.id = p_event;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'upload: unavailable' USING ERRCODE = 'P0001';
  END IF;
  IF NOT app.manages_event(p_event) AND (
       ev.status <> 'published'
       OR (ev.registration_opens_at IS NOT NULL AND ev.registration_opens_at > now())
       OR (ev.registration_closes_at IS NOT NULL AND ev.registration_closes_at <= now())
       OR ev.registration_paused_at IS NOT NULL
     ) THEN
    RAISE EXCEPTION 'upload: unavailable' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO f FROM public.form_fields x
   WHERE x.id = p_field AND x.event_id = p_event
     AND x.kind = 'file' AND x.archived_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'upload: unavailable' USING ERRCODE = 'P0001';
  END IF;
  IF NOT coalesce(f.settings -> 'accept' ? p_type, false) THEN
    RAISE EXCEPTION 'upload: type' USING ERRCODE = 'P0001';
  END IF;
  limit_mb := least(
    coalesce(CASE WHEN jsonb_typeof(f.settings -> 'maxSizeMb') = 'number'
                  THEN (f.settings ->> 'maxSizeMb')::numeric END, 10),
    10);
  IF p_bytes > limit_mb * 1048576 THEN
    RAISE EXCEPTION 'upload: too big' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.form_uploads (id, event_id, field_id, path, name, type, bytes)
  VALUES (new_id, p_event, p_field, p_event::text || '/' || new_id::text,
          left(name_clean, 200), p_type, p_bytes);
  RETURN QUERY SELECT new_id, p_event::text || '/' || new_id::text;
END;
$$;

-- Marks a pending upload checked, with what the server found in storage:
-- the real type and size, and the path the kept file is at (an image is
-- re-encoded to a new file). Once only; the size limit is checked again.
CREATE FUNCTION app.finish_form_upload(
  p_upload uuid, p_type text, p_bytes integer, p_path text
) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
AS $$
DECLARE
  u public.form_uploads%ROWTYPE;
  f public.form_fields%ROWTYPE;
  limit_mb numeric;
BEGIN
  SELECT * INTO u FROM public.form_uploads x WHERE x.id = p_upload FOR UPDATE;
  IF NOT FOUND OR u.status <> 'pending' THEN
    RAISE EXCEPTION 'upload: unavailable' USING ERRCODE = 'P0001';
  END IF;
  -- The kept file stays in the event's own folder.
  IF p_path IS NULL OR p_path NOT LIKE u.event_id::text || '/%' THEN
    RAISE EXCEPTION 'upload: bad input' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO f FROM public.form_fields x WHERE x.id = u.field_id;
  IF p_type IS NULL OR NOT coalesce(f.settings -> 'accept' ? p_type, false) THEN
    RAISE EXCEPTION 'upload: type' USING ERRCODE = 'P0001';
  END IF;
  limit_mb := least(
    coalesce(CASE WHEN jsonb_typeof(f.settings -> 'maxSizeMb') = 'number'
                  THEN (f.settings ->> 'maxSizeMb')::numeric END, 10),
    10);
  IF p_bytes IS NULL OR p_bytes < 1 OR p_bytes > limit_mb * 1048576 THEN
    RAISE EXCEPTION 'upload: too big' USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.form_uploads
     SET status = 'ready', type = p_type, bytes = p_bytes, path = p_path
   WHERE id = p_upload;
END;
$$;

REVOKE ALL ON FUNCTION app.start_form_upload(uuid, uuid, text, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.finish_form_upload(uuid, text, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.start_form_upload(uuid, uuid, text, text, integer) TO app_user;
GRANT EXECUTE ON FUNCTION app.finish_form_upload(uuid, text, integer, text) TO app_user;
