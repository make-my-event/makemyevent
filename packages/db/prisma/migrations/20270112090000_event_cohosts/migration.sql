-- Co-hosts (2026-12-30): another organization credited on an event.
--
-- The event's owner or an admin invites an organization; that
-- organization's owner or an admin accepts or declines. Accepted, it is
-- named beside the host on the event page and the event is listed on its
-- page too. Credit and listing only: a co-host's team gets no access to the
-- event, and its money stays with the host (user's decision).
--
-- Every change goes through the functions below, which check who may make
-- it; the table itself takes no writes from the app. A decline, a removal
-- and a co-host leaving all delete the row, so it can be asked again.

CREATE TABLE "event_cohosts" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "event_id" uuid NOT NULL,
  "organization_id" uuid NOT NULL,
  -- pending until the organization answers, then accepted.
  "status" text NOT NULL DEFAULT 'pending',
  "invited_by_id" uuid,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "responded_at" timestamptz,

  CONSTRAINT "event_cohosts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "event_cohosts_event_id_fkey" FOREIGN KEY ("event_id")
    REFERENCES "events" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "event_cohosts_organization_id_fkey" FOREIGN KEY ("organization_id")
    REFERENCES "organizations" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "event_cohosts_invited_by_id_fkey" FOREIGN KEY ("invited_by_id")
    REFERENCES "users" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "event_cohosts_status" CHECK (status IN ('pending', 'accepted')),
  CONSTRAINT "event_cohosts_answered" CHECK (
    (status = 'accepted') = (responded_at IS NOT NULL))
);

CREATE UNIQUE INDEX "event_cohosts_event_org_key"
  ON "event_cohosts" ("event_id", "organization_id");
-- An organization's page lists the events it co-hosts; its Overview lists
-- what waits for an answer.
CREATE INDEX "event_cohosts_organization_id_status_idx"
  ON "event_cohosts" ("organization_id", "status");

ALTER TABLE "event_cohosts" ENABLE ROW LEVEL SECURITY;

-- Accepted ones are as public as their event; the event's team and the
-- organization's team also see what is still pending.
CREATE POLICY "event_cohosts_read" ON "event_cohosts" FOR SELECT TO app_user
  USING (
    (status = 'accepted' AND app.can_see_event(event_id))
    OR app.team_role(event_id) IS NOT NULL
    OR app.org_role(organization_id) IS NOT NULL
  );

GRANT SELECT ON "event_cohosts" TO app_user;

-- The most an event names, pending ones included.
CREATE FUNCTION app.cohost_limit() RETURNS integer
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT 10 $$;

-- Invites an organization, by its handle, to co-host. Returns the new row's
-- id. Only the event's owner or an admin, at their full sign-in.
CREATE FUNCTION app.invite_cohost(target uuid, org_handle text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  ev public.events;
  org public.organizations;
  new_id uuid;
BEGIN
  SELECT * INTO ev FROM public.events e WHERE e.id = target FOR UPDATE;
  IF NOT FOUND OR ev.removed_at IS NOT NULL
     OR coalesce(app.team_role(target), '') NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'cohost: not allowed' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO org FROM public.organizations o
   WHERE o.handle = lower(btrim(org_handle));
  IF NOT FOUND THEN
    RAISE EXCEPTION 'cohost: no such organization' USING ERRCODE = 'P0001';
  END IF;
  IF org.id IS NOT DISTINCT FROM ev.organization_id THEN
    RAISE EXCEPTION 'cohost: already the host' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM public.event_cohosts c
              WHERE c.event_id = target AND c.organization_id = org.id) THEN
    RAISE EXCEPTION 'cohost: already invited' USING ERRCODE = 'P0001';
  END IF;
  IF (SELECT count(*) FROM public.event_cohosts c WHERE c.event_id = target)
     >= app.cohost_limit() THEN
    RAISE EXCEPTION 'cohost: too many' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.event_cohosts (event_id, organization_id, invited_by_id)
  VALUES (target, org.id, app.current_user_id())
  RETURNING id INTO new_id;

  INSERT INTO public.audit_log (event_id, organization_id, actor_id, action,
                                target_id, details)
  VALUES (target, org.id, app.current_user_id(), 'cohost.invite', new_id::text,
          jsonb_build_object('organization', org.handle));
  RETURN new_id;
END
$$;

-- Takes an organization off the event, invited or accepted: the event's
-- owner or an admin.
CREATE FUNCTION app.remove_cohost(row_id uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  c public.event_cohosts;
BEGIN
  SELECT * INTO c FROM public.event_cohosts x WHERE x.id = row_id FOR UPDATE;
  IF NOT FOUND
     OR coalesce(app.team_role(c.event_id), '') NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'cohost: not allowed' USING ERRCODE = 'P0001';
  END IF;
  DELETE FROM public.event_cohosts WHERE id = row_id;
  INSERT INTO public.audit_log (event_id, organization_id, actor_id, action,
                                target_id, details)
  VALUES (c.event_id, c.organization_id, app.current_user_id(), 'cohost.remove',
          row_id::text, jsonb_build_object('status', c.status));
END
$$;

-- The organization answers: accept, or decline (the row goes). Its owner or
-- an admin, at their full sign-in (app.org_access).
CREATE FUNCTION app.answer_cohost(row_id uuid, accept boolean) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  c public.event_cohosts;
BEGIN
  SELECT * INTO c FROM public.event_cohosts x WHERE x.id = row_id FOR UPDATE;
  IF NOT FOUND OR c.status <> 'pending'
     OR coalesce(app.org_access(c.organization_id), '') NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'cohost: not allowed' USING ERRCODE = 'P0001';
  END IF;
  IF accept THEN
    UPDATE public.event_cohosts SET status = 'accepted', responded_at = now()
     WHERE id = row_id;
  ELSE
    DELETE FROM public.event_cohosts WHERE id = row_id;
  END IF;
  INSERT INTO public.audit_log (event_id, organization_id, actor_id, action,
                                target_id)
  VALUES (c.event_id, c.organization_id, app.current_user_id(),
          CASE WHEN accept THEN 'cohost.accept' ELSE 'cohost.decline' END,
          row_id::text);
END
$$;

-- The organization stops co-hosting an event it had accepted.
CREATE FUNCTION app.leave_cohost(row_id uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  c public.event_cohosts;
BEGIN
  SELECT * INTO c FROM public.event_cohosts x WHERE x.id = row_id FOR UPDATE;
  IF NOT FOUND OR c.status <> 'accepted'
     OR coalesce(app.org_access(c.organization_id), '') NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'cohost: not allowed' USING ERRCODE = 'P0001';
  END IF;
  DELETE FROM public.event_cohosts WHERE id = row_id;
  INSERT INTO public.audit_log (event_id, organization_id, actor_id, action,
                                target_id)
  VALUES (c.event_id, c.organization_id, app.current_user_id(), 'cohost.leave',
          row_id::text);
END
$$;

-- Organizations to invite, for the search box: by name or handle, the
-- event's own host left out. Only for someone who may invite.
CREATE FUNCTION app.find_cohost_orgs(target uuid, q text)
  RETURNS TABLE (handle text, name text, logo_path text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT o.handle, o.name, o.logo_path
      FROM public.organizations o, public.events e
     WHERE e.id = target
       AND coalesce(app.team_role(target), '') IN ('owner', 'admin')
       AND o.id IS DISTINCT FROM e.organization_id
       AND length(btrim(q)) >= 2
       AND (o.name ILIKE '%' || replace(replace(btrim(q), '%', ''), '_', '') || '%'
            OR o.handle ILIKE replace(replace(lower(btrim(q)), '%', ''), '_', '') || '%')
     ORDER BY (o.handle = lower(btrim(q))) DESC, o.name
     LIMIT 6
  $$;

REVOKE ALL ON FUNCTION app.cohost_limit(), app.invite_cohost(uuid, text),
  app.remove_cohost(uuid), app.answer_cohost(uuid, boolean),
  app.leave_cohost(uuid), app.find_cohost_orgs(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.cohost_limit(), app.invite_cohost(uuid, text),
  app.remove_cohost(uuid), app.answer_cohost(uuid, boolean),
  app.leave_cohost(uuid), app.find_cohost_orgs(uuid, text) TO app_user;

-- Who hosts it, now with the co-hosts after the host, and each
-- organization's page and logo for the "Hosted by" list. The return type
-- changes, so the function is dropped and made again.
DROP FUNCTION app.public_hosts(uuid);
CREATE FUNCTION app.public_hosts(target uuid)
  RETURNS TABLE (name text, role text, handle text, logo_path text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT h.name, h.role, h.handle, h.logo_path FROM (
      SELECT coalesce(o.name, u.display_name) AS name, 'host' AS role,
             o.handle, o.logo_path, 0 AS rank, e.created_at AS since
        FROM public.events e
        JOIN public.users u ON u.id = e.host_user_id
        LEFT JOIN public.organizations o ON o.id = e.organization_id
       WHERE e.id = target
      UNION ALL
      SELECT o.name, 'cohost', o.handle, o.logo_path, 1, c.responded_at
        FROM public.event_cohosts c
        JOIN public.organizations o ON o.id = c.organization_id
       WHERE c.event_id = target AND c.status = 'accepted'
      UNION ALL
      SELECT m.display_name, 'admin', NULL, NULL, 2, m.joined_at
        FROM public.event_members m
       WHERE m.event_id = target AND m.role = 'admin'
         AND m.user_id IS NOT NULL
    ) h
    WHERE app.can_see_event(target)
    ORDER BY h.rank, h.since, h.name
    LIMIT 12
  $$;

REVOKE ALL ON FUNCTION app.public_hosts(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.public_hosts(uuid) TO app_user;

-- Who to email about a pending invitation: the organization's owner and its
-- joined admins, with the event and organization names. Only for the
-- event's owner or an admin, and only while the invitation is pending.
CREATE FUNCTION app.cohost_invite_mail(row_id uuid)
  RETURNS TABLE (email text, org_name text, org_handle text, event_title text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT DISTINCT lower(r.email), o.name, o.handle, e.title
      FROM public.event_cohosts c
      JOIN public.organizations o ON o.id = c.organization_id
      JOIN public.events e ON e.id = c.event_id
      CROSS JOIN LATERAL (
        SELECT u.email FROM public.users u WHERE u.id = o.owner_user_id
        UNION ALL
        SELECT m.email FROM public.organization_members m
         WHERE m.organization_id = o.id AND m.role = 'admin'
           AND m.user_id IS NOT NULL
      ) r
     WHERE c.id = row_id AND c.status = 'pending'
       AND coalesce(app.team_role(c.event_id), '') IN ('owner', 'admin')
       AND r.email IS NOT NULL
     LIMIT 10
  $$;

REVOKE ALL ON FUNCTION app.cohost_invite_mail(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.cohost_invite_mail(uuid) TO app_user;

-- An organization's co-host invitations and co-hosted events, for its
-- Overview: with the event's title, address, start and host, since the
-- organization's team may not be able to read a draft event itself. Only
-- for someone on the organization's team.
CREATE FUNCTION app.org_cohostings(org uuid)
  RETURNS TABLE (id uuid, status text, event_title text, event_slug text,
                 starts_at timestamptz, time_zone text, published boolean,
                 host_name text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT c.id, c.status, e.title, e.slug, e.starts_at, e.time_zone,
           e.status <> 'draft', coalesce(o.name, u.display_name)
      FROM public.event_cohosts c
      JOIN public.events e ON e.id = c.event_id
      JOIN public.users u ON u.id = e.host_user_id
      LEFT JOIN public.organizations o ON o.id = e.organization_id
     WHERE c.organization_id = org
       AND e.removed_at IS NULL
       AND app.org_role(org) IS NOT NULL
     ORDER BY c.status DESC, e.starts_at DESC NULLS LAST
     LIMIT 100
  $$;

REVOKE ALL ON FUNCTION app.org_cohostings(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.org_cohostings(uuid) TO app_user;
