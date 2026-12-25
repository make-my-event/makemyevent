-- ---------------------------------------------------------------------------
-- Sending certificates
--
-- A certificate (20261225090000_certificates) is sent when its time comes:
-- two hours after the event ends (so late check-ins count), or at a time
-- the organizer sets, or now once the event has ended. Each guest who
-- matches its rules is issued one: a row here, with its own ID ("MME-C-…")
-- and a copy of the design and of every word printed on it, so a later
-- change to the design doesn't change what was already sent. The guest is
-- emailed a link; the link is signed (lib/certificate-token.ts), so it is
-- never stored and can be sent again.
--
-- "Keep sending": for 30 days after the first send, guests who come to
-- match later (a late check-in, a fixed answer) are issued theirs too.
--
-- A revoked certificate stays, marked, so its link says it was revoked
-- rather than nothing. Reissuing revokes it and issues a new one. A test
-- goes to the organizer alone, with their own name, and counts nowhere.
--
-- The job that sends runs as app_certificates (app/api/certificates/run),
-- after QStash's signature is checked. It reads what deciding and drawing
-- needs, writes issued certificates and their email state, and marks a
-- certificate's first send done; nothing else.
-- ---------------------------------------------------------------------------

ALTER TABLE "certificates"
  ADD COLUMN "send_mode" text,
  ADD COLUMN "send_at" timestamptz,
  ADD COLUMN "follow_up" boolean NOT NULL DEFAULT false,
  ADD COLUMN "first_sent_at" timestamptz,
  ADD CONSTRAINT "certificates_send_mode"
    CHECK (send_mode IN ('after_end', 'at')),
  ADD CONSTRAINT "certificates_send_at"
    CHECK ((send_mode = 'at') = (send_at IS NOT NULL));

GRANT UPDATE (send_mode, send_at, follow_up) ON "certificates" TO app_user;
-- Prisma names every column with a default on insert.
GRANT INSERT (follow_up) ON "certificates" TO app_user;

-- Marking the first send done is the job's note, not an edit: who last
-- changed the certificate, and when, stay as they were.
CREATE OR REPLACE FUNCTION app.stamp_certificate() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.created_at := now();
    NEW.created_by_id := app.current_user_id();
    NEW.first_sent_at := NULL;
  ELSE
    NEW.created_at := OLD.created_at;
    NEW.created_by_id := OLD.created_by_id;
    IF to_jsonb(NEW) - 'first_sent_at' - 'updated_at' - 'updated_by_id'
       = to_jsonb(OLD) - 'first_sent_at' - 'updated_at' - 'updated_by_id' THEN
      NEW.updated_at := OLD.updated_at;
      NEW.updated_by_id := OLD.updated_by_id;
      RETURN NEW;
    END IF;
  END IF;
  NEW.updated_at := now();
  NEW.updated_by_id := app.current_user_id();
  RETURN NEW;
END
$$;

CREATE TABLE "certificate_issues" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "certificate_id" uuid NOT NULL,
  "event_id" uuid NOT NULL,
  -- Empty for a test, which goes to the organizer.
  "registration_id" uuid,
  "is_test" boolean NOT NULL DEFAULT false,
  "code" text NOT NULL,
  -- The name printed, and where it was emailed, as they were at issue.
  "name" text NOT NULL,
  "email" text NOT NULL,
  -- The design and the words printed (packages/core CertificateDesign,
  -- CertValues), as they were at issue.
  "design" jsonb NOT NULL,
  "printed" jsonb NOT NULL,
  "issued_at" timestamptz NOT NULL DEFAULT now(),
  "issued_by_id" uuid,
  "emailed_at" timestamptz,
  "email_attempts" smallint NOT NULL DEFAULT 0,
  "email_state" text,
  "viewed_at" timestamptz,
  "revoked_at" timestamptz,
  "revoked_by_id" uuid,

  CONSTRAINT "certificate_issues_pkey" PRIMARY KEY ("id"),
  -- The organizer can't delete a certificate once it was sent (the app
  -- asks them to revoke instead); a draft event's tests go with it.
  CONSTRAINT "certificate_issues_certificate_fkey"
    FOREIGN KEY ("certificate_id", "event_id")
    REFERENCES "certificates" ("id", "event_id") ON DELETE CASCADE,
  CONSTRAINT "certificate_issues_registration_fkey"
    FOREIGN KEY ("registration_id", "event_id")
    REFERENCES "registrations" ("id", "event_id") ON DELETE CASCADE,
  CONSTRAINT "certificate_issues_issued_by_fkey" FOREIGN KEY ("issued_by_id")
    REFERENCES "users" ("id") ON DELETE SET NULL,
  CONSTRAINT "certificate_issues_revoked_by_fkey" FOREIGN KEY ("revoked_by_id")
    REFERENCES "users" ("id") ON DELETE SET NULL,
  CONSTRAINT "certificate_issues_test"
    CHECK (is_test = (registration_id IS NULL)),
  CONSTRAINT "certificate_issues_code"
    CHECK (code ~ '^MME-C-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$'),
  CONSTRAINT "certificate_issues_lengths"
    CHECK (length(btrim(name)) BETWEEN 1 AND 80
       AND length(email) BETWEEN 3 AND 320),
  CONSTRAINT "certificate_issues_shapes"
    CHECK (jsonb_typeof(design) = 'object'
       AND jsonb_typeof(printed) = 'object'
       AND pg_column_size(design) <= 65536
       AND pg_column_size(printed) <= 65536),
  CONSTRAINT "certificate_issues_email_state"
    CHECK (email_state IN ('sent', 'delivered', 'bounced', 'complained',
                           'failed')),
  CONSTRAINT "certificate_issues_attempts"
    CHECK (email_attempts BETWEEN 0 AND 10),
  CONSTRAINT "certificate_issues_revoked"
    CHECK (revoked_by_id IS NULL OR revoked_at IS NOT NULL)
);

CREATE UNIQUE INDEX "certificate_issues_code_key"
  ON "certificate_issues" ("code");
-- One standing certificate of a kind per guest.
CREATE UNIQUE INDEX "certificate_issues_one_standing"
  ON "certificate_issues" ("certificate_id", "registration_id")
  WHERE revoked_at IS NULL AND registration_id IS NOT NULL;
CREATE INDEX "certificate_issues_certificate_id_issued_at_idx"
  ON "certificate_issues" ("certificate_id", "issued_at");
CREATE INDEX "certificate_issues_event_id_idx"
  ON "certificate_issues" ("event_id");
CREATE INDEX "certificate_issues_registration_id_idx"
  ON "certificate_issues" ("registration_id");
CREATE INDEX "certificate_issues_issued_by_id_idx"
  ON "certificate_issues" ("issued_by_id");
CREATE INDEX "certificate_issues_revoked_by_id_idx"
  ON "certificate_issues" ("revoked_by_id");
-- The job's queue: standing certificates not emailed yet.
CREATE INDEX "certificate_issues_unsent_idx"
  ON "certificate_issues" ("certificate_id")
  WHERE emailed_at IS NULL AND revoked_at IS NULL;

-- What was issued stays as it was issued: when, by whom, to whom, and what
-- it says. Revoking records who did it.
CREATE FUNCTION app.stamp_certificate_issue() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.issued_at := now();
    NEW.issued_by_id := app.current_user_id();
    NEW.emailed_at := NULL;
    NEW.email_attempts := 0;
    NEW.email_state := NULL;
    NEW.viewed_at := NULL;
    NEW.revoked_at := NULL;
    NEW.revoked_by_id := NULL;
    RETURN NEW;
  END IF;
  IF OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS NULL THEN
    RAISE EXCEPTION 'certificate_issues_revoked: a revoked certificate stays revoked';
  END IF;
  IF OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL THEN
    NEW.revoked_at := now();
    NEW.revoked_by_id := app.current_user_id();
  ELSE
    NEW.revoked_at := OLD.revoked_at;
    NEW.revoked_by_id := OLD.revoked_by_id;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER certificate_issues_stamp
  BEFORE INSERT OR UPDATE ON "certificate_issues"
  FOR EACH ROW EXECUTE FUNCTION app.stamp_certificate_issue();

REVOKE ALL ON FUNCTION app.stamp_certificate_issue() FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- The organizer: those who manage the event read every certificate issued,
-- issue one again (reissue, a test), email it again and revoke it. Nothing
-- printed on an issued certificate can be changed.
-- ---------------------------------------------------------------------------

ALTER TABLE "certificate_issues" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "certificate_issues" FROM PUBLIC;

GRANT SELECT ON "certificate_issues" TO app_user;
-- Prisma names every column with a default on insert.
GRANT INSERT (certificate_id, event_id, registration_id, is_test, code, name,
              email, design, printed, issued_at, email_attempts)
  ON "certificate_issues" TO app_user;
GRANT UPDATE (emailed_at, email_attempts, email_state, revoked_at)
  ON "certificate_issues" TO app_user;
-- Only tests are deleted by hand; the rest go only with their certificate.
GRANT DELETE ON "certificate_issues" TO app_user;

CREATE POLICY certificate_issues_select ON "certificate_issues"
  FOR SELECT TO app_user
  USING (app.manages_event(event_id));

CREATE POLICY certificate_issues_insert ON "certificate_issues"
  FOR INSERT TO app_user
  WITH CHECK (app.manages_event(event_id));

CREATE POLICY certificate_issues_update ON "certificate_issues"
  FOR UPDATE TO app_user
  USING (app.manages_event(event_id))
  WITH CHECK (app.manages_event(event_id));

CREATE POLICY certificate_issues_delete_tests ON "certificate_issues"
  FOR DELETE TO app_user
  USING (is_test AND app.manages_event(event_id));

DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.certificate_issues FROM %I', r);
    END IF;
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------
-- The guest: their certificate, by the issue its signed link names. The
-- server checks the link's signature before it asks.
-- ---------------------------------------------------------------------------

CREATE FUNCTION app.certificate_view(p_issue uuid)
  RETURNS TABLE (code text, name text, design jsonb, printed jsonb,
    issued_at timestamptz, revoked_at timestamptz, is_test boolean,
    certificate_name text, event_title text, event_slug text,
    event_status text, time_zone text, issuer text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT i.code, i.name, i.design, i.printed, i.issued_at, i.revoked_at,
           i.is_test, c.name, e.title, e.slug, e.status, e.time_zone,
           coalesce(o.name, u.display_name)
      FROM public.certificate_issues i
      JOIN public.certificates c ON c.id = i.certificate_id
      JOIN public.events e ON e.id = i.event_id
      JOIN public.users u ON u.id = e.host_user_id
      LEFT JOIN public.organizations o ON o.id = e.organization_id
     WHERE i.id = p_issue
  $$;

-- The first time the guest opens it: the report's "Viewed". The page asks
-- once it has loaded in a browser, so a mail scanner fetching the link
-- doesn't count, and the event's team opening it from the report doesn't
-- either.
CREATE FUNCTION app.certificate_seen(p_issue uuid) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    UPDATE public.certificate_issues
       SET viewed_at = now()
     WHERE id = p_issue AND viewed_at IS NULL AND NOT is_test
       AND NOT coalesce(app.manages_event(event_id), false)
  $$;

REVOKE ALL ON FUNCTION app.certificate_view(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.certificate_seen(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.certificate_view(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.certificate_seen(uuid) TO app_user;

-- ---------------------------------------------------------------------------
-- The sending job's role.
-- ---------------------------------------------------------------------------

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_certificates') THEN
    CREATE ROLE app_certificates NOLOGIN;
  END IF;
END
$$;

GRANT app_certificates TO CURRENT_USER;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_login') THEN
    GRANT app_certificates TO app_login WITH INHERIT FALSE, SET TRUE, ADMIN FALSE;
  END IF;
END
$$;
GRANT USAGE ON SCHEMA app TO app_certificates;
GRANT EXECUTE ON FUNCTION app.current_user_id() TO app_certificates;
-- The certificates table's checks run again when the job marks one sent.
GRANT EXECUTE ON FUNCTION app.cert_layers_ok(jsonb, uuid, int, int),
  app.cert_rules_ok(jsonb) TO app_certificates;

-- What deciding who gets it reads (lib/certificate-audience.ts), and what
-- the words printed are made from.
GRANT SELECT (id, event_id, name, image_path, image_width, image_height,
              layers, match, rules, send_mode, send_at, follow_up,
              first_sent_at)
  ON "certificates" TO app_certificates;
GRANT UPDATE (first_sent_at) ON "certificates" TO app_certificates;
GRANT SELECT (id, title, slug, status, starts_at, ends_at, time_zone, format,
              venue_name, venue_address)
  ON "events" TO app_certificates;
GRANT SELECT (id, event_id, status, attendee_name, attendee_email, team_name,
              ticket_type_id)
  ON "registrations" TO app_certificates;
GRANT SELECT (id, event_id, name) ON "ticket_types" TO app_certificates;
GRANT SELECT (registration_id, event_id, event_day_id)
  ON "check_ins" TO app_certificates;
GRANT SELECT (id, event_id) ON "event_days" TO app_certificates;
GRANT SELECT (ticket_type_id, event_day_id) ON "ticket_type_days"
  TO app_certificates;
GRANT SELECT (registration_id, event_id, field_id, value, other_text)
  ON "registration_answers" TO app_certificates;
GRANT SELECT (id, event_id, kind, core, label, placeholder, help, required,
              settings, show_if, archived_at, position)
  ON "form_fields" TO app_certificates;
GRANT SELECT, INSERT (certificate_id, event_id, registration_id, is_test,
              code, name, email, design, printed, issued_at, email_attempts)
  ON "certificate_issues" TO app_certificates;
GRANT UPDATE (emailed_at, email_attempts, email_state)
  ON "certificate_issues" TO app_certificates;

CREATE POLICY certificates_job ON "certificates"
  FOR SELECT TO app_certificates USING (true);
CREATE POLICY certificates_job_sent ON "certificates"
  FOR UPDATE TO app_certificates USING (true) WITH CHECK (true);
CREATE POLICY events_certificates_job ON "events"
  FOR SELECT TO app_certificates USING (true);
CREATE POLICY registrations_certificates_job ON "registrations"
  FOR SELECT TO app_certificates USING (true);
CREATE POLICY ticket_types_certificates_job ON "ticket_types"
  FOR SELECT TO app_certificates USING (true);
CREATE POLICY check_ins_certificates_job ON "check_ins"
  FOR SELECT TO app_certificates USING (true);
CREATE POLICY event_days_certificates_job ON "event_days"
  FOR SELECT TO app_certificates USING (true);
CREATE POLICY ticket_type_days_certificates_job ON "ticket_type_days"
  FOR SELECT TO app_certificates USING (true);
CREATE POLICY registration_answers_certificates_job ON "registration_answers"
  FOR SELECT TO app_certificates USING (true);
CREATE POLICY form_fields_certificates_job ON "form_fields"
  FOR SELECT TO app_certificates USING (true);
CREATE POLICY certificate_issues_job_select ON "certificate_issues"
  FOR SELECT TO app_certificates USING (NOT is_test);
CREATE POLICY certificate_issues_job_insert ON "certificate_issues"
  FOR INSERT TO app_certificates WITH CHECK (NOT is_test);
CREATE POLICY certificate_issues_job_update ON "certificate_issues"
  FOR UPDATE TO app_certificates USING (NOT is_test) WITH CHECK (NOT is_test);

-- Who an event's certificates come from, for the job's email and page.
CREATE FUNCTION app.certificate_issuer(p_event uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT coalesce(o.name, u.display_name)
      FROM public.events e
      JOIN public.users u ON u.id = e.host_user_id
      LEFT JOIN public.organizations o ON o.id = e.organization_id
     WHERE e.id = p_event
  $$;

REVOKE ALL ON FUNCTION app.certificate_issuer(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.certificate_issuer(uuid)
  TO app_certificates, app_user;

-- ---------------------------------------------------------------------------
-- Resend's webhook: a certificate email delivered, bounced or reported as
-- spam, found by the issue id it was tagged with.
-- ---------------------------------------------------------------------------

CREATE FUNCTION app.record_certificate_mail(p_issue uuid, p_state text)
  RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    UPDATE public.certificate_issues
       SET email_state = p_state
     WHERE id = p_issue
       AND p_state IN ('delivered', 'bounced', 'complained')
       -- A bounce or complaint is the last word; delivered never undoes it.
       AND (p_state <> 'delivered'
            OR email_state IS NULL OR email_state = 'sent')
  $$;

REVOKE ALL ON FUNCTION app.record_certificate_mail(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_certificate_mail(uuid, text)
  TO app_mail_reports;

-- ---------------------------------------------------------------------------
-- My tickets: the signed-in guest's own certificates, standing ones only
-- (a revoked one drops off; a reissued one shows its new copy). Tests are
-- the organizer's and never show. The server signs each link.
-- ---------------------------------------------------------------------------

CREATE FUNCTION app.my_certificates()
  RETURNS TABLE (id uuid, registration_id uuid, certificate_name text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT i.id, i.registration_id, c.name
      FROM public.certificate_issues i
      JOIN public.registrations r
        ON r.id = i.registration_id AND r.event_id = i.event_id
      JOIN public.certificates c ON c.id = i.certificate_id
     WHERE r.user_id = app.current_user_id()
       AND i.revoked_at IS NULL
       AND NOT i.is_test
     ORDER BY c.created_at, c.id
  $$;

REVOKE ALL ON FUNCTION app.my_certificates() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_certificates() TO app_user;
