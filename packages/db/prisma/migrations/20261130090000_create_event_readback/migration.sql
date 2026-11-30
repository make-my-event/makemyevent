-- Create Event failed for an owner who hadn't used two-step sign-in this
-- session: "new row violates row-level security policy for table events".
--
-- events_select (20261126120000_two_step_sign_in) lets an owner below the
-- second step read their own event only while it is a private draft, asked
-- through app.is_private_draft(id). That function looks the event up by id,
-- and inside the INSERT ... RETURNING that creates it (Prisma reads the new
-- row back) the lookup can't see the row yet: the answer is false, the row
-- is hidden from its own creator, and the insert is refused. The same trap
-- 20261122090000_events_select_host fixed once before.
--
-- The rule now reads the row's own status, which the new row has, and asks
-- the database only what a new event can't have yet: guests or a team.
-- Who can see what is unchanged.

CREATE FUNCTION app.nobody_in(target uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT NOT EXISTS (SELECT 1 FROM public.registrations r WHERE r.event_id = target)
       AND NOT EXISTS (SELECT 1 FROM public.event_members m WHERE m.event_id = target)
  $$;

REVOKE ALL ON FUNCTION app.nobody_in(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.nobody_in(uuid) TO app_user;

ALTER POLICY events_select ON "events"
  USING (
    status <> 'draft'
    OR (host_user_id = app.current_user_id()
        AND (app.has_two_step() OR app.nobody_in(id)))
    OR app.on_team(id)
  );
