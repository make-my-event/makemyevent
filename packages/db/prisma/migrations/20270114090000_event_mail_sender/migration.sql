-- The event Overview's custom mail card (2026-12-30): for an organization's
-- event, the address its guest emails are sent from when the organization
-- has its own mail server, and whether this person may change that. The
-- address is on every guest email anyway; the server, username and login
-- stay readable only by the organization's owner and admins (its policy).
-- For anyone on the event's team; nothing for a personal event.
CREATE FUNCTION app.event_mail_sender(target uuid)
  RETURNS TABLE (from_address text, can_manage boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT s.from_address,
           coalesce(app.org_role(e.organization_id) IN ('owner', 'admin'), false)
      FROM public.events e
      LEFT JOIN public.org_mail_servers s ON s.organization_id = e.organization_id
     WHERE e.id = target
       AND e.organization_id IS NOT NULL
       AND app.team_role(target) IS NOT NULL
  $$;

REVOKE ALL ON FUNCTION app.event_mail_sender(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.event_mail_sender(uuid) TO app_user;
