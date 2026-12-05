-- Organization team and danger zone.
--
-- An organization gets a team like an event's, with the same four roles:
--
--   owner      everything (organizations.owner_user_id; never a row here)
--   admin      everything, the team and settings included, except deleting
--              the organization or handing it on
--   organizer  creates and runs the organization's events; not its team or
--              settings
--   volunteer  the guest list and check-in at the organization's events
--
-- An organization role reaches every event the organization hosts: the
-- event's own team still counts, and the higher of the two roles wins.
--
-- Two-step sign-in as for events: a volunteer never needs it; everyone else
-- does, except an owner whose organization has no one else in it yet (as a
-- host's private draft).
--
-- Danger zone: the owner hands the organization to one of its admins, or
-- deletes it while it hosts no events; anyone else may leave its team.
-- Team changes, hand-overs and deletes are written to the audit log by the
-- database itself.

-- ---------------------------------------------------------------------------
-- The team
-- ---------------------------------------------------------------------------

CREATE TABLE "organization_members" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "display_name" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "user_id" UUID,
    "joined_at" TIMESTAMPTZ,
    "invited_by_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "organization_members_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "organization_members_organization_id_email_key"
  ON "organization_members"("organization_id", "email");
CREATE UNIQUE INDEX "organization_members_organization_id_user_id_key"
  ON "organization_members"("organization_id", "user_id");
-- Claiming invitations on sign-in looks them up by email.
CREATE INDEX "organization_members_email_idx" ON "organization_members"("email");
CREATE INDEX "organization_members_user_id_idx" ON "organization_members"("user_id");
CREATE INDEX "organization_members_invited_by_id_idx"
  ON "organization_members"("invited_by_id");

ALTER TABLE "organization_members"
  ADD CONSTRAINT "organization_members_organization_id_fkey"
    FOREIGN KEY ("organization_id") REFERENCES "organizations"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  -- Deleting an account takes its memberships with it.
  ADD CONSTRAINT "organization_members_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "organization_members_invited_by_id_fkey"
    FOREIGN KEY ("invited_by_id") REFERENCES "users"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "organization_members"
  ADD CONSTRAINT "organization_members_role"
    CHECK (role IN ('admin', 'organizer', 'volunteer')),
  ADD CONSTRAINT "organization_members_email"
    CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 320),
  ADD CONSTRAINT "organization_members_display_name_length"
    CHECK (length(btrim(display_name)) BETWEEN 1 AND 100),
  -- Joined means both: who, and when.
  ADD CONSTRAINT "organization_members_joined"
    CHECK ((user_id IS NULL) = (joined_at IS NULL));

CREATE TRIGGER organization_members_stamp_insert
  BEFORE INSERT ON "organization_members"
  FOR EACH ROW EXECUTE FUNCTION app.stamp_insert('with_updated_at');

CREATE TRIGGER organization_members_touch_updated_at
  BEFORE UPDATE ON "organization_members"
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Roles
-- ---------------------------------------------------------------------------

-- This person's role in the organization, whatever their sign-in level.
CREATE FUNCTION app.org_role(target uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT CASE
      WHEN o.owner_user_id = app.current_user_id() THEN 'owner'
      ELSE (
        SELECT m.role FROM public.organization_members m
        WHERE m.organization_id = o.id AND m.user_id = app.current_user_id()
      )
    END
    FROM public.organizations o
    WHERE o.id = target
  $$;

-- No one else in it, invited or joined.
CREATE FUNCTION app.org_is_private(target uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT NOT EXISTS (
      SELECT 1 FROM public.organization_members m WHERE m.organization_id = target
    )
  $$;

-- The role this session may act with: a volunteer always; anyone else at
-- the second step, or the owner while no one else is in it.
CREATE FUNCTION app.org_access(target uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT r.role FROM (SELECT app.org_role(target) AS role) r
    WHERE r.role = 'volunteer' OR app.has_two_step()
      OR (r.role = 'owner' AND app.org_is_private(target))
  $$;

-- Higher roles first: the one that wins when two apply.
CREATE FUNCTION app.role_rank(role text) RETURNS integer
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  SET search_path = pg_catalog
  AS $$
    SELECT CASE role
      WHEN 'owner' THEN 4 WHEN 'admin' THEN 3
      WHEN 'organizer' THEN 2 WHEN 'volunteer' THEN 1 ELSE 0 END
  $$;

REVOKE ALL ON FUNCTION app.org_role(uuid), app.org_is_private(uuid),
  app.org_access(uuid), app.role_rank(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.org_role(uuid), app.org_is_private(uuid),
  app.org_access(uuid), app.role_rank(text) TO app_user;

-- ---------------------------------------------------------------------------
-- Events: an organization role reaches the organization's events
-- ---------------------------------------------------------------------------

-- A private draft is also one whose organization has no one else in it.
CREATE OR REPLACE FUNCTION app.is_private_draft(target uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM public.events e
      WHERE e.id = target AND e.status = 'draft'
        AND (e.organization_id IS NULL OR app.org_is_private(e.organization_id))
    )
    AND NOT EXISTS (SELECT 1 FROM public.registrations r WHERE r.event_id = target)
    AND NOT EXISTS (SELECT 1 FROM public.event_members m WHERE m.event_id = target)
  $$;

CREATE OR REPLACE FUNCTION app.nobody_in(target uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT NOT EXISTS (SELECT 1 FROM public.registrations r WHERE r.event_id = target)
       AND NOT EXISTS (SELECT 1 FROM public.event_members m WHERE m.event_id = target)
       AND NOT EXISTS (
         SELECT 1 FROM public.events e
         JOIN public.organization_members om ON om.organization_id = e.organization_id
         WHERE e.id = target
       )
  $$;

-- The event's role for this person: its own team's, or their organization
-- role on an event the organization hosts, whichever is higher.
CREATE OR REPLACE FUNCTION app.team_role(target uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT r.role FROM (
      SELECT CASE
        WHEN app.role_rank(own.role) >= app.role_rank(org.role) THEN own.role
        ELSE org.role
      END AS role
      FROM public.events e
      CROSS JOIN LATERAL (
        SELECT CASE
          WHEN e.host_user_id = app.current_user_id() THEN 'owner'
          ELSE (
            SELECT m.role FROM public.event_members m
            WHERE m.event_id = e.id AND m.user_id = app.current_user_id()
          )
        END AS role
      ) own
      CROSS JOIN LATERAL (
        SELECT CASE WHEN e.organization_id IS NULL THEN NULL
          ELSE app.org_role(e.organization_id) END AS role
      ) org
      WHERE e.id = target
    ) r
    WHERE r.role = 'volunteer' OR app.has_two_step()
      OR (r.role = 'owner' AND app.is_private_draft(target))
  $$;

-- The same as lists, for the policies on guests (see guest_reads).
CREATE OR REPLACE FUNCTION app.team_events() RETURNS uuid[]
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT coalesce(array_agg(id), '{}') FROM (
      SELECT e.id FROM public.events e
        WHERE e.host_user_id = app.current_user_id()
          AND (app.has_two_step() OR app.is_private_draft(e.id))
      UNION
      SELECT m.event_id FROM public.event_members m
        WHERE m.user_id = app.current_user_id()
          AND (m.role = 'volunteer' OR app.has_two_step())
      UNION
      SELECT e.id FROM public.events e
        JOIN public.organizations o ON o.id = e.organization_id
        WHERE o.owner_user_id = app.current_user_id()
          AND (app.has_two_step() OR app.is_private_draft(e.id))
      UNION
      SELECT e.id FROM public.events e
        JOIN public.organization_members om
          ON om.organization_id = e.organization_id
        WHERE om.user_id = app.current_user_id()
          AND (om.role = 'volunteer' OR app.has_two_step())
    ) mine
  $$;

CREATE OR REPLACE FUNCTION app.managed_events() RETURNS uuid[]
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT coalesce(array_agg(id), '{}') FROM (
      SELECT e.id FROM public.events e
        WHERE e.host_user_id = app.current_user_id()
          AND (app.has_two_step() OR app.is_private_draft(e.id))
      UNION
      SELECT m.event_id FROM public.event_members m
        WHERE m.user_id = app.current_user_id()
          AND m.role IN ('admin', 'organizer') AND app.has_two_step()
      UNION
      SELECT e.id FROM public.events e
        JOIN public.organizations o ON o.id = e.organization_id
        WHERE o.owner_user_id = app.current_user_id()
          AND (app.has_two_step() OR app.is_private_draft(e.id))
      UNION
      SELECT e.id FROM public.events e
        JOIN public.organization_members om
          ON om.organization_id = e.organization_id
        WHERE om.user_id = app.current_user_id()
          AND om.role IN ('admin', 'organizer') AND app.has_two_step()
    ) mine
  $$;

-- Who creates an event under an organization: its owner, admins and
-- organizers. The creator is still the event's host.
ALTER POLICY events_insert ON "events"
  WITH CHECK (
    host_user_id = app.current_user_id()
    AND (
      organization_id IS NULL
      OR app.org_access(organization_id) IN ('owner', 'admin', 'organizer')
    )
  );

-- A draft is deleted by its host, or by the owner of the organization
-- hosting it.
ALTER POLICY events_delete ON "events"
  USING (
    status = 'draft' AND (
      (host_user_id = app.current_user_id()
        AND (app.has_two_step() OR app.is_private_draft(id)))
      OR (organization_id IS NOT NULL
        AND app.org_access(organization_id) = 'owner')
    )
  );

-- Whether this person must have two-step sign-in: as before, or they run an
-- organization with others in it, or are (or are invited as) an admin or
-- organizer of one.
CREATE OR REPLACE FUNCTION app.runs_events() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM public.events e
      WHERE e.host_user_id = app.current_user_id()
        AND NOT app.is_private_draft(e.id)
    ) OR EXISTS (
      SELECT 1 FROM public.event_members m
      WHERE m.user_id = app.current_user_id()
        AND m.role IN ('admin', 'organizer')
    ) OR EXISTS (
      SELECT 1 FROM public.users u
      JOIN public.event_members m ON m.email = u.email
      WHERE u.id = app.current_user_id() AND m.user_id IS NULL
        AND m.role IN ('admin', 'organizer')
    ) OR EXISTS (
      SELECT 1 FROM public.organizations o
      WHERE o.owner_user_id = app.current_user_id()
        AND NOT app.org_is_private(o.id)
    ) OR EXISTS (
      SELECT 1 FROM public.organization_members om
      WHERE om.user_id = app.current_user_id()
        AND om.role IN ('admin', 'organizer')
    ) OR EXISTS (
      SELECT 1 FROM public.users u
      JOIN public.organization_members om ON om.email = u.email
      WHERE u.id = app.current_user_id() AND om.user_id IS NULL
        AND om.role IN ('admin', 'organizer')
    )
  $$;

-- Invitations, event and organization alike, become memberships on sign-in.
CREATE OR REPLACE FUNCTION app.claim_invites() RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  claimed integer;
  more integer;
BEGIN
  UPDATE public.event_members m
    SET user_id = u.id, joined_at = now(), display_name = u.display_name
    FROM public.users u
    WHERE u.id = app.current_user_id()
      AND m.email = u.email
      AND m.user_id IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM public.event_members x
        WHERE x.event_id = m.event_id AND x.user_id = u.id
      );
  GET DIAGNOSTICS claimed = ROW_COUNT;
  UPDATE public.organization_members m
    SET user_id = u.id, joined_at = now(), display_name = u.display_name
    FROM public.users u
    WHERE u.id = app.current_user_id()
      AND m.email = u.email
      AND m.user_id IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM public.organization_members x
        WHERE x.organization_id = m.organization_id AND x.user_id = u.id
      );
  GET DIAGNOSTICS more = ROW_COUNT;
  RETURN claimed + more;
END
$$;

-- Names follow the account on both teams.
CREATE OR REPLACE FUNCTION app.follow_member_name() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  UPDATE public.event_members SET display_name = NEW.display_name
    WHERE user_id = NEW.id AND display_name IS DISTINCT FROM NEW.display_name;
  UPDATE public.organization_members SET display_name = NEW.display_name
    WHERE user_id = NEW.id AND display_name IS DISTINCT FROM NEW.display_name;
  RETURN NULL;
END
$$;

-- The team sees the owner's name.
CREATE POLICY users_select_org_owner ON "users"
  FOR SELECT TO app_user
  USING (EXISTS (
    SELECT 1 FROM public.organizations o
    WHERE o.owner_user_id = users.id AND app.org_role(o.id) IS NOT NULL
  ));

-- ---------------------------------------------------------------------------
-- Organizations: admins edit; only the owner deletes
-- ---------------------------------------------------------------------------

-- A parent must belong to the organization's owner, whoever is editing.
ALTER POLICY organizations_update ON "organizations"
  USING (app.org_access(id) IN ('owner', 'admin'))
  WITH CHECK (
    app.org_access(id) IN ('owner', 'admin')
    AND (
      parent_id IS NULL
      OR EXISTS (
        SELECT 1 FROM "organizations" p
        WHERE p.id = organizations.parent_id
          AND p.owner_user_id = organizations.owner_user_id
      )
    )
  );

-- While it hosts events the foreign key refuses (events.organization_id is
-- RESTRICT); the page says so first.
GRANT DELETE ON "organizations" TO app_user;
CREATE POLICY organizations_delete ON "organizations"
  FOR DELETE TO app_user
  USING (app.org_access(id) = 'owner');

ALTER POLICY organization_links_insert ON "organization_links"
  WITH CHECK (app.org_access(organization_id) IN ('owner', 'admin'));
ALTER POLICY organization_links_delete ON "organization_links"
  USING (app.org_access(organization_id) IN ('owner', 'admin'));

-- ---------------------------------------------------------------------------
-- Who may change the team
-- ---------------------------------------------------------------------------

ALTER TABLE "organization_members" ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  api_role text;
BEGIN
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role);
    EXECUTE format('REVOKE ALL ON "organization_members" FROM %I', api_role);
  END LOOP;
END
$$;

GRANT SELECT, DELETE ON "organization_members" TO app_user;
-- created_at and updated_at only because Prisma sends them; the stamp
-- triggers overwrite them.
GRANT INSERT (organization_id, email, display_name, role, invited_by_id,
  created_at, updated_at) ON "organization_members" TO app_user;
GRANT UPDATE (role, updated_at) ON "organization_members" TO app_user;

-- The team sees the team; anyone sees their own row.
CREATE POLICY organization_members_select ON "organization_members"
  FOR SELECT TO app_user
  USING (
    app.org_access(organization_id) IS NOT NULL
    OR user_id = app.current_user_id()
  );

CREATE POLICY organization_members_insert ON "organization_members"
  FOR INSERT TO app_user
  WITH CHECK (
    app.org_access(organization_id) IN ('owner', 'admin')
    AND invited_by_id = app.current_user_id()
    AND app.has_two_step()
  );

CREATE POLICY organization_members_update ON "organization_members"
  FOR UPDATE TO app_user
  USING (app.org_access(organization_id) IN ('owner', 'admin'))
  WITH CHECK (
    app.org_access(organization_id) IN ('owner', 'admin')
    AND app.has_two_step()
  );

-- Removed by the owner or an admin, or leaving of their own accord.
CREATE POLICY organization_members_delete ON "organization_members"
  FOR DELETE TO app_user
  USING (
    app.org_access(organization_id) IN ('owner', 'admin')
    OR user_id = app.current_user_id()
  );

-- ---------------------------------------------------------------------------
-- The audit log: the database writes every team change, hand-over and delete
-- ---------------------------------------------------------------------------

-- No foreign key: the record outlives what it records, and the log is
-- append-only, so a key that cleared itself could never let a delete go.
ALTER TABLE "audit_log" ADD COLUMN "organization_id" uuid;
CREATE INDEX "audit_log_organization_id_at_idx"
  ON "audit_log" ("organization_id", "at" DESC);

-- The owner and admins read the organization's entries.
CREATE POLICY audit_log_select_org ON "audit_log"
  FOR SELECT TO app_user
  USING (
    organization_id IS NOT NULL
    AND app.org_access(organization_id) IN ('owner', 'admin')
  );

CREATE FUNCTION app.audit_org_members() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.audit_log (organization_id, action, target_id, details)
      VALUES (NEW.organization_id, 'org_member.add', NEW.id::text,
              jsonb_build_object('email', NEW.email, 'role', NEW.role));
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.role IS DISTINCT FROM OLD.role THEN
      INSERT INTO public.audit_log (organization_id, action, target_id, details)
        VALUES (NEW.organization_id, 'org_member.role', NEW.id::text,
                jsonb_build_object('email', NEW.email, 'from', OLD.role,
                                   'to', NEW.role));
    END IF;
  ELSIF TG_OP = 'DELETE' THEN
    -- Gone with the organization: its delete is the entry.
    IF EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = OLD.organization_id) THEN
      INSERT INTO public.audit_log (organization_id, action, target_id, details)
        VALUES (OLD.organization_id,
                CASE WHEN OLD.user_id = app.current_user_id()
                  THEN 'org_member.leave' ELSE 'org_member.remove' END,
                OLD.id::text,
                jsonb_build_object('email', OLD.email, 'role', OLD.role));
    END IF;
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION app.audit_org_members() FROM PUBLIC;

CREATE TRIGGER organization_members_audit
  AFTER INSERT OR UPDATE OF role OR DELETE ON "organization_members"
  FOR EACH ROW EXECUTE FUNCTION app.audit_org_members();

CREATE FUNCTION app.audit_org_delete() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  INSERT INTO public.audit_log (organization_id, action, target_id, details)
    VALUES (OLD.id, 'organization.delete', OLD.id::text,
            jsonb_build_object('handle', OLD.handle, 'name', OLD.name));
  RETURN OLD;
END
$$;
REVOKE ALL ON FUNCTION app.audit_org_delete() FROM PUBLIC;

CREATE TRIGGER organizations_audit_delete
  BEFORE DELETE ON "organizations"
  FOR EACH ROW EXECUTE FUNCTION app.audit_org_delete();

-- ---------------------------------------------------------------------------
-- Handing the organization on
-- ---------------------------------------------------------------------------

-- The owner, at the second step, gives the organization to one of its
-- joined admins. The old owner stays on as an admin. A parent that belonged
-- to the old owner is let go: it is not the new owner's to file under.
CREATE FUNCTION app.transfer_organization(target uuid, member uuid)
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  org public.organizations;
  heir public.organization_members;
  me public.users;
BEGIN
  SELECT * INTO org FROM public.organizations o WHERE o.id = target FOR UPDATE;
  IF NOT FOUND OR org.owner_user_id IS DISTINCT FROM app.current_user_id() THEN
    RAISE EXCEPTION 'transfer: not yours' USING ERRCODE = 'P0001';
  END IF;
  IF NOT app.has_two_step() THEN
    RAISE EXCEPTION 'transfer: two-step' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO heir FROM public.organization_members m
    WHERE m.id = member AND m.organization_id = target FOR UPDATE;
  IF NOT FOUND OR heir.user_id IS NULL OR heir.role <> 'admin' THEN
    RAISE EXCEPTION 'transfer: not an admin' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO me FROM public.users u WHERE u.id = org.owner_user_id;

  DELETE FROM public.organization_members m WHERE m.id = heir.id;
  UPDATE public.organizations o
    SET owner_user_id = heir.user_id,
        parent_id = CASE WHEN EXISTS (
          SELECT 1 FROM public.organizations p
          WHERE p.id = o.parent_id AND p.owner_user_id = heir.user_id
        ) THEN o.parent_id ELSE NULL END
    WHERE o.id = target;
  INSERT INTO public.organization_members
    (organization_id, email, display_name, role, user_id, joined_at,
     invited_by_id)
    VALUES (target, me.email, me.display_name, 'admin', me.id, now(),
            heir.user_id);
  INSERT INTO public.audit_log (organization_id, action, target_id, details)
    VALUES (target, 'organization.transfer', heir.user_id::text,
            jsonb_build_object('from', me.email, 'to', heir.email));
END
$$;
REVOKE ALL ON FUNCTION app.transfer_organization(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.transfer_organization(uuid, uuid) TO app_user;
