-- ---------------------------------------------------------------------------
-- Bounce and spam reports on invite emails, and pausing a sender
--
-- Resend tells us, by signed webhook, when an email hard-bounced or its
-- reader marked it as spam. Resend already stops sending to those addresses
-- itself (its suppression list, team-wide), so no list is kept here. What it
-- doesn't do is tell one organizer from another: every organizer sends from
-- makemyevent.org, and Resend pauses the whole account above a 4% bounce
-- rate or a 0.08% spam rate (resend.com/docs/knowledge-base/
-- account-quotas-and-limits). So the same rule is applied here to each
-- sender of invite emails, as Luma blocks one calendar's email "due to high
-- bounce rates or spam complaints" (help.luma.com/p/account-review-and-
-- appeals):
--
--   paused when, since the later of 30 days ago and its last resume,
--     spam reports  >= 2  and above 0.08% of the invite emails it sent, or
--     hard bounces  >= 3  and above 4% of them.
--
-- The minimum counts are ours, so that one report on a small event isn't
-- enough. A sender is an organization, or a host for events not under one,
-- as for the weekly limit (20261219130000_invite_mail_limit). Only invite
-- emails are counted: they are the ones sent to people who haven't
-- registered, and the only ones whose sends are counted. A paused sender
-- can't send invite emails until a platform admin resumes it; both are in
-- the audit log. No recipient address is kept.
-- ---------------------------------------------------------------------------

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_mail_reports') THEN
    CREATE ROLE app_mail_reports NOLOGIN;
  END IF;
END
$$;

GRANT app_mail_reports TO CURRENT_USER;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_login') THEN
    GRANT app_mail_reports TO app_login WITH INHERIT FALSE, SET TRUE, ADMIN FALSE;
  END IF;
END
$$;
GRANT USAGE ON SCHEMA app TO app_mail_reports;

-- One row per webhook, its id being Resend's svix-id: a retry is the same
-- id, so it is recorded once.
CREATE TABLE "mail_reports" (
  "id" text NOT NULL,
  "kind" text NOT NULL,
  "email_id" text,
  "event_id" uuid,
  "organization_id" uuid,
  "host_user_id" uuid,
  "at" timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT "mail_reports_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "mail_reports_organization_fkey" FOREIGN KEY ("organization_id")
    REFERENCES "organizations" ("id") ON DELETE CASCADE,
  CONSTRAINT "mail_reports_host_fkey" FOREIGN KEY ("host_user_id")
    REFERENCES "users" ("id") ON DELETE CASCADE,
  CONSTRAINT "mail_reports_kind" CHECK (kind IN ('bounce', 'complaint')),
  CONSTRAINT "mail_reports_whose" CHECK (
    (organization_id IS NULL) <> (host_user_id IS NULL)),
  CONSTRAINT "mail_reports_lengths" CHECK (
    length(id) BETWEEN 1 AND 100 AND length(email_id) BETWEEN 1 AND 100)
);
CREATE INDEX "mail_reports_organization_id_at_idx"
  ON "mail_reports" ("organization_id", "at");
CREATE INDEX "mail_reports_host_user_id_at_idx"
  ON "mail_reports" ("host_user_id", "at");
ALTER TABLE "mail_reports" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "mail_reports" FROM PUBLIC;

-- A sender's invite emails, paused. Resuming keeps the row, with who and
-- when; at most one open pause per sender.
CREATE TABLE "invite_mail_pauses" (
  "id" bigint GENERATED ALWAYS AS IDENTITY,
  "organization_id" uuid,
  "host_user_id" uuid,
  "reason" text NOT NULL,
  "sent" integer NOT NULL,
  "bounces" integer NOT NULL,
  "complaints" integer NOT NULL,
  "paused_at" timestamptz NOT NULL DEFAULT now(),
  "resumed_at" timestamptz,
  "resumed_by" uuid,

  CONSTRAINT "invite_mail_pauses_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "invite_mail_pauses_organization_fkey" FOREIGN KEY ("organization_id")
    REFERENCES "organizations" ("id") ON DELETE CASCADE,
  CONSTRAINT "invite_mail_pauses_host_fkey" FOREIGN KEY ("host_user_id")
    REFERENCES "users" ("id") ON DELETE CASCADE,
  CONSTRAINT "invite_mail_pauses_resumed_by_fkey" FOREIGN KEY ("resumed_by")
    REFERENCES "users" ("id") ON DELETE SET NULL,
  CONSTRAINT "invite_mail_pauses_reason" CHECK (reason IN ('complaints', 'bounces')),
  CONSTRAINT "invite_mail_pauses_whose" CHECK (
    (organization_id IS NULL) <> (host_user_id IS NULL))
);
CREATE UNIQUE INDEX "invite_mail_pauses_open_idx"
  ON "invite_mail_pauses" ((coalesce(organization_id, host_user_id)))
  WHERE resumed_at IS NULL;
CREATE INDEX "invite_mail_pauses_organization_id_idx"
  ON "invite_mail_pauses" ("organization_id");
CREATE INDEX "invite_mail_pauses_host_user_id_idx"
  ON "invite_mail_pauses" ("host_user_id");
ALTER TABLE "invite_mail_pauses" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "invite_mail_pauses" FROM PUBLIC;

-- The weekly limit's state gains `paused`.
DROP FUNCTION app.invite_mail_allowance(uuid);
DROP FUNCTION app.invite_mail_state(uuid);

CREATE FUNCTION app.invite_mail_state(p_event uuid)
  RETURNS TABLE (organization_id uuid, host_user_id uuid, own_server boolean,
    verified boolean, weekly_limit integer, used integer, paused boolean)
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
           ), 0),
           EXISTS (
             SELECT 1 FROM public.invite_mail_pauses p
             WHERE p.resumed_at IS NULL
               AND (CASE WHEN e.organization_id IS NULL
                         THEN p.host_user_id = e.host_user_id
                         ELSE p.organization_id = e.organization_id END))
    FROM public.events e
    LEFT JOIN public.org_mail_servers m ON m.organization_id = e.organization_id
    LEFT JOIN public.org_mail_trust t ON t.organization_id = e.organization_id
    WHERE e.id = p_event
  $$;
REVOKE ALL ON FUNCTION app.invite_mail_state(uuid) FROM PUBLIC;

CREATE FUNCTION app.invite_mail_allowance(p_event uuid)
  RETURNS TABLE (own_server boolean, verified boolean, in_org boolean,
    weekly_limit integer, used integer, paused boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF NOT app.manages_event(p_event) THEN
    RAISE EXCEPTION 'invite mail: not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT s.own_server, s.verified, s.organization_id IS NOT NULL,
           s.weekly_limit, s.used, s.paused
    FROM app.invite_mail_state(p_event) s;
END
$$;
REVOKE ALL ON FUNCTION app.invite_mail_allowance(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.invite_mail_allowance(uuid) TO app_user;

-- As before, and: a paused sender is refused ('invite mail: paused'), and
-- sends are kept 31 days, for the 30-day rates.
CREATE OR REPLACE FUNCTION app.claim_invite_mail(p_event uuid, p_count integer)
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

  PERFORM pg_advisory_xact_lock(hashtextextended(
    'invite-mail:' || coalesce(s.organization_id, s.host_user_id)::text, 0));
  SELECT * INTO s FROM app.invite_mail_state(p_event);
  IF s.paused THEN
    RAISE EXCEPTION 'invite mail: paused' USING ERRCODE = 'P0001';
  END IF;
  IF s.used + p_count > s.weekly_limit THEN
    RAISE EXCEPTION 'invite mail: over %', greatest(s.weekly_limit - s.used, 0)
      USING ERRCODE = 'P0001';
  END IF;

  DELETE FROM public.invite_mail_sends x
  WHERE x.at < now() - interval '31 days'
    AND (x.organization_id = s.organization_id
         OR x.host_user_id = s.host_user_id);
  INSERT INTO public.invite_mail_sends (organization_id, host_user_id,
                                        event_id, sent)
    VALUES (s.organization_id, s.host_user_id, p_event, p_count)
    RETURNING id INTO new_id;
  RETURN new_id;
END
$$;

-- Records one verified report and pauses its sender when it crosses the
-- line. The sender comes from the tags our server put on the email when it
-- sent it, never from anything a person sent. Returns 'duplicate',
-- 'recorded' or 'paused'.
CREATE FUNCTION app.record_mail_report(p_id text, p_kind text, p_email_id text,
                                       p_event uuid, p_org uuid, p_host uuid)
  RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  v_since timestamptz;
  v_sent integer;
  v_bounces integer;
  v_complaints integer;
  v_why text;
BEGIN
  IF (p_org IS NULL) = (p_host IS NULL) THEN
    RAISE EXCEPTION 'mail report: sender' USING ERRCODE = '22023';
  END IF;
  -- A sender deleted since: nothing left to pause.
  IF p_org IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.organizations o WHERE o.id = p_org)
     OR p_host IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.users u WHERE u.id = p_host) THEN
    RETURN 'recorded';
  END IF;

  INSERT INTO public.mail_reports (id, kind, email_id, event_id,
                                   organization_id, host_user_id)
    VALUES (p_id, p_kind, p_email_id, p_event, p_org, p_host)
    ON CONFLICT (id) DO NOTHING;
  IF NOT FOUND THEN
    RETURN 'duplicate';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(
    'invite-mail:' || coalesce(p_org, p_host)::text, 0));
  IF EXISTS (SELECT 1 FROM public.invite_mail_pauses p
             WHERE p.resumed_at IS NULL
               AND coalesce(p.organization_id, p.host_user_id)
                   = coalesce(p_org, p_host)) THEN
    RETURN 'recorded';
  END IF;

  SELECT greatest(now() - interval '30 days', coalesce(max(p.resumed_at),
                  '-infinity'::timestamptz))
    INTO v_since
    FROM public.invite_mail_pauses p
   WHERE coalesce(p.organization_id, p.host_user_id) = coalesce(p_org, p_host);
  SELECT coalesce(sum(s.sent), 0)::integer INTO v_sent
    FROM public.invite_mail_sends s
   WHERE s.at > v_since
     AND coalesce(s.organization_id, s.host_user_id) = coalesce(p_org, p_host);
  SELECT count(*) FILTER (WHERE r.kind = 'bounce')::integer,
         count(*) FILTER (WHERE r.kind = 'complaint')::integer
    INTO v_bounces, v_complaints
    FROM public.mail_reports r
   WHERE r.at > v_since
     AND coalesce(r.organization_id, r.host_user_id) = coalesce(p_org, p_host);

  v_why := CASE
    WHEN v_complaints >= 2 AND v_complaints * 10000 > v_sent * 8 THEN 'complaints'
    WHEN v_bounces >= 3 AND v_bounces * 100 > v_sent * 4 THEN 'bounces'
  END;
  IF v_why IS NULL THEN
    RETURN 'recorded';
  END IF;

  INSERT INTO public.invite_mail_pauses (organization_id, host_user_id,
                                         reason, sent, bounces, complaints)
    VALUES (p_org, p_host, v_why, v_sent, v_bounces, v_complaints);
  INSERT INTO public.audit_log (event_id, organization_id, action, target_id,
                                details)
    VALUES (p_event, p_org, 'mail.invites_paused',
            coalesce(p_org, p_host)::text,
            jsonb_build_object('reason', v_why, 'sent', v_sent,
                               'bounces', v_bounces, 'complaints', v_complaints,
                               'host', p_host));
  RETURN 'paused';
END
$$;
REVOKE ALL ON FUNCTION app.record_mail_report(text, text, text, uuid, uuid, uuid)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_mail_report(text, text, text, uuid, uuid, uuid)
  TO app_mail_reports;

-- The admin page's paused senders. Platform admins only.
CREATE FUNCTION app.admin_mail_pauses()
  RETURNS TABLE (id bigint, organization_id uuid, handle text, name text,
    host_email text, reason text, sent integer, bounces integer,
    complaints integer, paused_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF NOT app.is_platform_admin() THEN
    RAISE EXCEPTION 'invite mail: not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT p.id, p.organization_id, o.handle, coalesce(o.name, u.display_name),
           u.email, p.reason, p.sent, p.bounces, p.complaints, p.paused_at
    FROM public.invite_mail_pauses p
    LEFT JOIN public.organizations o ON o.id = p.organization_id
    LEFT JOIN public.users u ON u.id = p.host_user_id
    WHERE p.resumed_at IS NULL
    ORDER BY p.paused_at DESC
    LIMIT 500;
END
$$;
REVOKE ALL ON FUNCTION app.admin_mail_pauses() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.admin_mail_pauses() TO app_user;

-- Lets a paused sender send invites again; its rates start afresh from now.
-- Platform admins only; in the audit log.
CREATE FUNCTION app.resume_invite_mail(p_pause bigint)
  RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  done public.invite_mail_pauses;
BEGIN
  IF NOT app.is_platform_admin() THEN
    RAISE EXCEPTION 'invite mail: not allowed' USING ERRCODE = '42501';
  END IF;
  UPDATE public.invite_mail_pauses p
     SET resumed_at = now(), resumed_by = app.current_user_id()
   WHERE p.id = p_pause AND p.resumed_at IS NULL
  RETURNING * INTO done;
  IF done.id IS NULL THEN
    RAISE EXCEPTION 'invite mail: not paused' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO public.audit_log (organization_id, action, target_id, details)
    VALUES (done.organization_id, 'mail.invites_resumed',
            coalesce(done.organization_id, done.host_user_id)::text,
            jsonb_build_object('pause', done.id, 'reason', done.reason,
                               'host', done.host_user_id));
END
$$;
REVOKE ALL ON FUNCTION app.resume_invite_mail(bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.resume_invite_mail(bigint) TO app_user;
