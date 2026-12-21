-- ---------------------------------------------------------------------------
-- A weekly limit on ticket invite emails sent through MakeMyEvent's mail
--
-- Ticket invites are the only emails that go to people who haven't
-- registered, which is what Luma and Eventbrite cap, so as not to get the
-- shared sender marked as spam. Luma's numbers: 15 a week until the
-- calendar is verified, 500 after, for every event of that calendar
-- (help.luma.com/p/send-limits).
--
--   An organization's events   share the organization's limit: 15 a week,
--                              or what a platform admin set on verifying it
--                              (500 unless changed).
--   An event hosted by a       counts under its host: 15 a week.
--   person, not an org
--   An organization with its   no limit: the emails go out through its own
--   own mail server            server (20261218130000_org_mail_server).
--
-- "A week" is the last seven days, rolling. Only invite emails count: a
-- pass, a cancellation or a waiting-list offer follows something a guest
-- did, and always sends.
--
-- Verifying an organization and taking it back are privileged actions, in
-- the append-only audit log.
-- ---------------------------------------------------------------------------

-- Organizations a platform admin verified for the higher limit. No role
-- reads or writes it except through the functions below.
CREATE TABLE "org_mail_trust" (
  "organization_id" uuid NOT NULL,
  "weekly_limit" integer NOT NULL DEFAULT 500,
  "note" text,
  "verified_by" uuid,
  "verified_at" timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT "org_mail_trust_pkey" PRIMARY KEY ("organization_id"),
  CONSTRAINT "org_mail_trust_organization_fkey" FOREIGN KEY ("organization_id")
    REFERENCES "organizations" ("id") ON DELETE CASCADE,
  CONSTRAINT "org_mail_trust_verified_by_fkey" FOREIGN KEY ("verified_by")
    REFERENCES "users" ("id") ON DELETE SET NULL,
  CONSTRAINT "org_mail_trust_limit" CHECK (weekly_limit BETWEEN 1 AND 100000),
  CONSTRAINT "org_mail_trust_note" CHECK (length(note) BETWEEN 1 AND 200)
);
ALTER TABLE "org_mail_trust" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "org_mail_trust" FROM PUBLIC;

-- Invite emails sent through MakeMyEvent's mail: one row per send, under
-- the organization or, for a person's own event, the host. No key on the
-- event: deleting a draft must not hand its sends back.
CREATE TABLE "invite_mail_sends" (
  "id" bigint GENERATED ALWAYS AS IDENTITY,
  "organization_id" uuid,
  "host_user_id" uuid,
  "event_id" uuid NOT NULL,
  "sent" integer NOT NULL,
  "at" timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT "invite_mail_sends_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "invite_mail_sends_organization_fkey" FOREIGN KEY ("organization_id")
    REFERENCES "organizations" ("id") ON DELETE CASCADE,
  CONSTRAINT "invite_mail_sends_host_fkey" FOREIGN KEY ("host_user_id")
    REFERENCES "users" ("id") ON DELETE CASCADE,
  CONSTRAINT "invite_mail_sends_whose" CHECK (
    (organization_id IS NULL) <> (host_user_id IS NULL)),
  CONSTRAINT "invite_mail_sends_sent" CHECK (sent BETWEEN 0 AND 50)
);
CREATE INDEX "invite_mail_sends_organization_id_at_idx"
  ON "invite_mail_sends" ("organization_id", "at");
CREATE INDEX "invite_mail_sends_host_user_id_at_idx"
  ON "invite_mail_sends" ("host_user_id", "at");
ALTER TABLE "invite_mail_sends" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "invite_mail_sends" FROM PUBLIC;

-- Where an event's invite emails stand, without checking who asks: for the
-- functions below only.
CREATE FUNCTION app.invite_mail_state(p_event uuid)
  RETURNS TABLE (organization_id uuid, host_user_id uuid, own_server boolean,
    verified boolean, weekly_limit integer, used integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT e.organization_id,
           CASE WHEN e.organization_id IS NULL THEN e.host_user_id END,
           m.organization_id IS NOT NULL,
           t.organization_id IS NOT NULL,
           coalesce(t.weekly_limit, 15),
           coalesce((
             SELECT sum(s.sent)::integer FROM public.invite_mail_sends s
             WHERE s.at > now() - interval '7 days'
               AND (CASE WHEN e.organization_id IS NULL
                         THEN s.host_user_id = e.host_user_id
                         ELSE s.organization_id = e.organization_id END)
           ), 0)
    FROM public.events e
    LEFT JOIN public.org_mail_servers m ON m.organization_id = e.organization_id
    LEFT JOIN public.org_mail_trust t ON t.organization_id = e.organization_id
    WHERE e.id = p_event
  $$;
REVOKE ALL ON FUNCTION app.invite_mail_state(uuid) FROM PUBLIC;

-- The Tickets section's line: how many invite emails are left this week.
-- Those who manage the event only.
CREATE FUNCTION app.invite_mail_allowance(p_event uuid)
  RETURNS TABLE (own_server boolean, verified boolean, in_org boolean,
    weekly_limit integer, used integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF NOT app.manages_event(p_event) THEN
    RAISE EXCEPTION 'invite mail: not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT s.own_server, s.verified, s.organization_id IS NOT NULL,
           s.weekly_limit, s.used
    FROM app.invite_mail_state(p_event) s;
END
$$;
REVOKE ALL ON FUNCTION app.invite_mail_allowance(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.invite_mail_allowance(uuid) TO app_user;

-- Takes `p_count` invite emails from this week's limit, all or none, before
-- they are sent. Returns the send's id, to settle with what was really sent,
-- or NULL when the organization's own server sends them (no limit). Over
-- the limit it refuses with how many are left: 'invite mail: over N'.
CREATE FUNCTION app.claim_invite_mail(p_event uuid, p_count integer)
  RETURNS bigint
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  s record;
  new_id bigint;
BEGIN
  IF NOT app.manages_event(p_event) THEN
    RAISE EXCEPTION 'invite mail: not allowed' USING ERRCODE = '42501';
  END IF;
  IF p_count IS NULL OR p_count NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'invite mail: count' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO s FROM app.invite_mail_state(p_event);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invite mail: not allowed' USING ERRCODE = '42501';
  END IF;
  IF s.own_server THEN
    RETURN NULL;
  END IF;

  -- One send at a time per organization or host, so two at once can't both
  -- fit under the limit; then count again, under the lock.
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'invite-mail:' || coalesce(s.organization_id, s.host_user_id)::text, 0));
  SELECT * INTO s FROM app.invite_mail_state(p_event);
  IF s.used + p_count > s.weekly_limit THEN
    RAISE EXCEPTION 'invite mail: over %', greatest(s.weekly_limit - s.used, 0)
      USING ERRCODE = 'P0001';
  END IF;

  -- Sends older than the week count for nothing: cleared as we go.
  DELETE FROM public.invite_mail_sends x
  WHERE x.at < now() - interval '8 days'
    AND (x.organization_id = s.organization_id
         OR x.host_user_id = s.host_user_id);
  INSERT INTO public.invite_mail_sends (organization_id, host_user_id,
                                        event_id, sent)
    VALUES (s.organization_id, s.host_user_id, p_event, p_count)
    RETURNING id INTO new_id;
  RETURN new_id;
END
$$;
REVOKE ALL ON FUNCTION app.claim_invite_mail(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.claim_invite_mail(uuid, integer) TO app_user;

-- After sending: gives back what didn't go out. Only ever lowers a send,
-- only within the hour, and only for someone who manages its event.
CREATE FUNCTION app.settle_invite_mail(p_send bigint, p_sent integer)
  RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    UPDATE public.invite_mail_sends
       SET sent = least(sent, greatest(coalesce(p_sent, 0), 0))
     WHERE id = p_send
       AND at > now() - interval '1 hour'
       AND app.manages_event(event_id)
  $$;
REVOKE ALL ON FUNCTION app.settle_invite_mail(bigint, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.settle_invite_mail(bigint, integer) TO app_user;

-- The admin page: verified organizations, and those at their limit this
-- week that aren't (the ones likely to ask). Platform admins only.
CREATE FUNCTION app.admin_mail_orgs()
  RETURNS TABLE (organization_id uuid, handle text, name text,
    verified boolean, weekly_limit integer, used integer, note text,
    verified_at timestamptz, own_server boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF NOT app.is_platform_admin() THEN
    RAISE EXCEPTION 'invite mail: not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    WITH week AS (
      SELECT s.organization_id AS org, sum(s.sent)::integer AS used
      FROM public.invite_mail_sends s
      WHERE s.organization_id IS NOT NULL
        AND s.at > now() - interval '7 days'
      GROUP BY s.organization_id
    )
    SELECT o.id, o.handle, o.name, t.organization_id IS NOT NULL,
           coalesce(t.weekly_limit, 15), coalesce(w.used, 0), t.note,
           t.verified_at,
           EXISTS (SELECT 1 FROM public.org_mail_servers m
                   WHERE m.organization_id = o.id)
    FROM public.organizations o
    LEFT JOIN public.org_mail_trust t ON t.organization_id = o.id
    LEFT JOIN week w ON w.org = o.id
    WHERE t.organization_id IS NOT NULL OR coalesce(w.used, 0) >= 15
    ORDER BY t.organization_id IS NOT NULL, t.verified_at DESC NULLS LAST,
             o.handle
    LIMIT 500;
END
$$;
REVOKE ALL ON FUNCTION app.admin_mail_orgs() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.admin_mail_orgs() TO app_user;

-- Verifies an organization by its handle, or changes its limit or note.
-- Platform admins only; in the audit log.
CREATE FUNCTION app.verify_org_mail(p_handle text, p_limit integer,
                                    p_note text)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  org uuid;
  before integer;
BEGIN
  IF NOT app.is_platform_admin() THEN
    RAISE EXCEPTION 'invite mail: not allowed' USING ERRCODE = '42501';
  END IF;
  SELECT o.id INTO org FROM public.organizations o
  WHERE o.handle = lower(btrim(p_handle));
  IF org IS NULL THEN
    RAISE EXCEPTION 'invite mail: no such organization' USING ERRCODE = 'P0001';
  END IF;
  SELECT t.weekly_limit INTO before FROM public.org_mail_trust t
  WHERE t.organization_id = org;
  INSERT INTO public.org_mail_trust (organization_id, weekly_limit, note,
                                     verified_by)
    VALUES (org, p_limit, nullif(btrim(p_note), ''), app.current_user_id())
  ON CONFLICT (organization_id) DO UPDATE
    SET weekly_limit = EXCLUDED.weekly_limit, note = EXCLUDED.note,
        verified_by = EXCLUDED.verified_by, verified_at = now();
  INSERT INTO public.audit_log (organization_id, action, target_id, details)
    VALUES (org, 'org.mail_verify', org::text,
            jsonb_build_object('weekly_limit', p_limit,
                               'previous_limit', before,
                               'note', nullif(btrim(p_note), '')));
  RETURN org;
END
$$;
REVOKE ALL ON FUNCTION app.verify_org_mail(text, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.verify_org_mail(text, integer, text) TO app_user;

-- Takes a verification back: the organization returns to 15 a week.
-- Platform admins only; in the audit log.
CREATE FUNCTION app.unverify_org_mail(p_org uuid)
  RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  before integer;
BEGIN
  IF NOT app.is_platform_admin() THEN
    RAISE EXCEPTION 'invite mail: not allowed' USING ERRCODE = '42501';
  END IF;
  DELETE FROM public.org_mail_trust t WHERE t.organization_id = p_org
    RETURNING t.weekly_limit INTO before;
  IF before IS NULL THEN
    RAISE EXCEPTION 'invite mail: not verified' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO public.audit_log (organization_id, action, target_id, details)
    VALUES (p_org, 'org.mail_unverify', p_org::text,
            jsonb_build_object('previous_limit', before));
END
$$;
REVOKE ALL ON FUNCTION app.unverify_org_mail(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.unverify_org_mail(uuid) TO app_user;
