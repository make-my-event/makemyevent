-- A guest's own files, for their ticket page. Like app.ticket_view, it is
-- asked for one registration of one event, after the server has checked
-- the guest's signed link for those two ids (lib/pass-token.ts): it shows
-- the files that registration holds, and nothing of anyone else's.
CREATE FUNCTION app.guest_uploads(p_registration uuid, p_event uuid)
RETURNS TABLE (id uuid, field_id uuid, name text, type text, bytes integer, path text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
AS $$
  SELECT u.id, u.field_id, u.name, u.type, u.bytes, u.path
    FROM public.form_uploads u
    JOIN public.registrations r ON r.id = u.registration_id AND r.event_id = u.event_id
   WHERE u.registration_id = p_registration AND u.event_id = p_event
     AND u.status = 'ready'
   ORDER BY u.attached_at
$$;

REVOKE ALL ON FUNCTION app.guest_uploads(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.guest_uploads(uuid, uuid) TO app_user;
