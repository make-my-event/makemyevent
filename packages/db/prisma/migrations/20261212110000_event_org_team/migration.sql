-- An event's team list shows the people who reach it through its
-- organization: the organization's owner and its team, "via" the
-- organization. Anyone on the event's team may see them, as they see the
-- event's own team; the organization's own rules would show them only to
-- its team. Read-only: they are managed in the organization's settings.
CREATE FUNCTION app.event_org_team(target uuid)
  RETURNS TABLE (email text, display_name text, role text, user_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT u.email, u.display_name, 'owner'::text, o.owner_user_id
    FROM public.events e
    JOIN public.organizations o ON o.id = e.organization_id
    JOIN public.users u ON u.id = o.owner_user_id
    WHERE e.id = target AND app.on_team(target)
    UNION ALL
    SELECT m.email,
           CASE WHEN m.user_id IS NULL THEN m.email ELSE m.display_name END,
           m.role, m.user_id
    FROM public.events e
    JOIN public.organization_members m ON m.organization_id = e.organization_id
    WHERE e.id = target AND app.on_team(target)
  $$;

REVOKE ALL ON FUNCTION app.event_org_team(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.event_org_team(uuid) TO app_user;
