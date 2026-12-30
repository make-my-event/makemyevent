-- File questions can be answered now (20270115090000_form_uploads), so the
-- rules that kept them off published events go, and an answer to a file
-- question holds its upload.
--
-- An answer's value is the upload's id. Saving the answer attaches that
-- upload to the registration; changing or clearing it lets the old one go
-- (registration_id back to null, cleared later with its file). This is one
-- trigger, so every way answers are saved does it alike: registering,
-- paying, applying again, accepting a transferred ticket, Edit submission.
--
-- The trigger itself never refuses: a payment being recorded must not fail
-- over a file. Whoever saves answers checks them first, in the same
-- transaction, with app.require_form_uploads.

DROP TRIGGER events_publish_files ON "events";
DROP TRIGGER form_fields_no_file_when_published ON "form_fields";
DROP FUNCTION app.refuse_file_question_on_publish();
DROP FUNCTION app.refuse_file_question_when_published();

-- Uploading is for a published event that hasn't ended (or its managers),
-- not only while registration is open: a guest accepting a transferred
-- ticket, or applying again, answers the form later. A file counts for
-- nothing until a registration takes it.
CREATE OR REPLACE FUNCTION app.start_form_upload(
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
       OR (ev.ends_at IS NOT NULL AND ev.ends_at <= now())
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

-- An answer value that names an upload: a JSON string holding a uuid.
CREATE FUNCTION app.upload_of(value jsonb) RETURNS uuid
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog
AS $$
  SELECT CASE
    WHEN jsonb_typeof(value) = 'string'
     AND (value #>> '{}') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    THEN (value #>> '{}')::uuid
  END
$$;

-- Refuses answers whose file isn't ready to be taken: every answer to one
-- of the event's file questions must name an upload that has been checked,
-- for that question, and held by nobody else (or by p_registration, which
-- already has it). The rows are locked until the transaction ends, so the
-- answers saved next attach them. p_answers is the [{field_id, value}]
-- list app.register_self takes.
CREATE FUNCTION app.require_form_uploads(
  p_event uuid, p_answers jsonb, p_registration uuid DEFAULT NULL
) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
AS $$
DECLARE
  a record;
  wanted uuid;
BEGIN
  FOR a IN
    SELECT x.field_id, x.value
      FROM jsonb_to_recordset(coalesce(p_answers, '[]'::jsonb))
        AS x(field_id uuid, value jsonb)
      JOIN public.form_fields f ON f.id = x.field_id
     WHERE f.event_id = p_event AND f.kind = 'file'
       AND x.value IS NOT NULL AND x.value <> 'null'::jsonb
  LOOP
    wanted := app.upload_of(a.value);
    IF wanted IS NULL OR NOT EXISTS (
         SELECT 1 FROM public.form_uploads u
          WHERE u.id = wanted AND u.event_id = p_event
            AND u.field_id = a.field_id AND u.status = 'ready'
            AND (u.registration_id IS NULL
                 OR u.registration_id IS NOT DISTINCT FROM p_registration)
          FOR UPDATE
       ) THEN
      RAISE EXCEPTION 'upload: not ready' USING ERRCODE = 'P0001';
    END IF;
  END LOOP;
END;
$$;

-- Run only inside the functions and trigger above, as their owner.
REVOKE ALL ON FUNCTION app.upload_of(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.require_form_uploads(uuid, jsonb, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.require_form_uploads(uuid, jsonb, uuid) TO app_user;

-- Keeps form_uploads in step with the answers to file questions.
CREATE FUNCTION app.attach_form_upload() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
AS $$
DECLARE
  reg uuid := coalesce(NEW.registration_id, OLD.registration_id);
  ev uuid := coalesce(NEW.event_id, OLD.event_id);
  fld uuid := coalesce(NEW.field_id, OLD.field_id);
  wanted uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.form_fields f
                  WHERE f.id = fld AND f.kind = 'file') THEN
    RETURN NULL;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    wanted := app.upload_of(NEW.value);
  END IF;
  -- Let go of whatever this answer held before, unless it is still the one.
  UPDATE public.form_uploads
     SET registration_id = NULL, attached_at = NULL
   WHERE registration_id = reg AND field_id = fld
     AND id IS DISTINCT FROM wanted;
  IF wanted IS NOT NULL THEN
    -- Only a checked upload of this event and question, held by no one
    -- else; anything else stays as it was (app.require_form_uploads has
    -- already refused it where refusing is right).
    UPDATE public.form_uploads
       SET registration_id = reg, attached_at = coalesce(attached_at, now())
     WHERE id = wanted AND event_id = ev AND field_id = fld
       AND status = 'ready'
       AND (registration_id IS NULL OR registration_id = reg);
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER registration_answers_form_upload
  AFTER INSERT OR UPDATE OF value OR DELETE ON "registration_answers"
  FOR EACH ROW EXECUTE FUNCTION app.attach_form_upload();

REVOKE ALL ON FUNCTION app.attach_form_upload() FROM PUBLIC;
