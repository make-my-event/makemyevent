-- ---------------------------------------------------------------------------
-- Event finance: who may see an event's money
--
-- An event's Finance section, and its orders, are for the event's own
-- owner, admins and organizers, and for its organization's owner and
-- admins. Not for volunteers, and not for an organization's organizers or
-- volunteers, although their organization role reaches every event of the
-- organization (app.team_role). So this asks about the two roles apart,
-- never the merged one.
--
-- Money needs the second sign-in step, as every role but a volunteer does;
-- a private draft's owner is let in without it, as app.team_role does
-- (a private draft has nothing sold).
-- ---------------------------------------------------------------------------

CREATE FUNCTION app.finance_access(target uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM public.events e
      WHERE e.id = target
        AND (
          e.host_user_id = app.current_user_id()
          OR EXISTS (
            SELECT 1 FROM public.event_members m
            WHERE m.event_id = e.id
              AND m.user_id = app.current_user_id()
              AND m.role IN ('admin', 'organizer')
          )
          OR (e.organization_id IS NOT NULL
              AND app.org_role(e.organization_id) IN ('owner', 'admin'))
        )
        AND (app.has_two_step() OR app.is_private_draft(e.id))
    )
  $$;

REVOKE ALL ON FUNCTION app.finance_access(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.finance_access(uuid) TO app_user;

-- Orders carry what each guest paid and what the organizer is owed: read by
-- those with finance access, and by the buyer's own account. (Before this,
-- by anyone who manages the event, an organization's organizers included;
-- no page read them that way.)
DROP POLICY "orders_select" ON "orders";
CREATE POLICY "orders_select" ON "orders" FOR SELECT TO app_user
  USING (app.finance_access(event_id) OR user_id = app.current_user_id());
