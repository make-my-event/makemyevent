-- The emails an event sends after it ends (Post Event): a thank-you to
-- guests who were checked in, and a "sorry we missed you" to confirmed
-- guests who weren't. One of each per event at most. Neither goes before
-- the event is over, and neither goes until the organizer sets a time:
-- a row with no send_at is off.
--
-- The words are JSON (packages/core postEmailContent): a heading, a few
-- paragraphs of plain, bold or linked text, an optional button and a
-- sign-off. No HTML is ever stored; the email is built from these on the
-- server. The app checks every field before a write; the checks here hold
-- the outline, so a write that gets past the app still can't store
-- anything else.

-- CreateTable
CREATE TABLE "post_event_emails" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "event_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "content" JSONB NOT NULL,
    -- When it goes; null while it is off. The app and the job both hold it
    -- to after the event's end.
    "send_at" TIMESTAMPTZ,
    -- Set by the job on its first run. Guests checked in later get it for
    -- 30 days after.
    "first_sent_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_id" UUID,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by_id" UUID,

    CONSTRAINT "post_event_emails_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "post_event_emails_event_id_kind_key"
  ON "post_event_emails"("event_id", "kind");
CREATE UNIQUE INDEX "post_event_emails_id_event_id_key"
  ON "post_event_emails"("id", "event_id");
CREATE INDEX "post_event_emails_created_by_id_idx"
  ON "post_event_emails"("created_by_id");
CREATE INDEX "post_event_emails_updated_by_id_idx"
  ON "post_event_emails"("updated_by_id");

ALTER TABLE "post_event_emails" ADD CONSTRAINT "post_event_emails_event_id_fkey"
  FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "post_event_emails" ADD CONSTRAINT "post_event_emails_created_by_id_fkey"
  FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
ALTER TABLE "post_event_emails" ADD CONSTRAINT "post_event_emails_updated_by_id_fkey"
  FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- Every {…} in the words names a known fill-in (core MAIL_FIELDS).
CREATE FUNCTION app.mail_fill_ins_ok(t text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog
  AS $$
    SELECT NOT EXISTS (
      SELECT 1 FROM regexp_matches(t, '\{([a-z_]+)\}', 'g') m
      WHERE m[1] NOT IN ('guest_name', 'event_title', 'event_date', 'hosted_by'))
  $$;

-- A link a guest can open: https, no spaces.
CREATE FUNCTION app.mail_url_ok(u jsonb) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog
  AS $$
    SELECT jsonb_typeof(u) = 'string'
      AND char_length(u #>> '{}') <= 500
      AND (u #>> '{}') ~ '^https://[^[:space:]]+$'
  $$;

-- A string of at most `max` characters, no control characters (line breaks
-- only where `breaks`), its fill-ins known.
CREATE FUNCTION app.mail_text_ok(t jsonb, max int, breaks boolean) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog
  AS $$
    SELECT jsonb_typeof(t) = 'string'
      AND char_length(t #>> '{}') <= max
      AND (t #>> '{}') !~ (CASE WHEN breaks
            THEN '[\x01-\x09\x0b-\x1f\x7f]' ELSE '[\x01-\x1f\x7f]' END)
      AND app.mail_fill_ins_ok(t #>> '{}')
  $$;

-- The outline of the words: exactly these four keys; 1–8 paragraphs of 1–40
-- runs, each run a non-empty text, maybe bold (true only), maybe a link;
-- the button null or a label and a link; at most 4000 characters of words
-- and 32 kB in all.
CREATE FUNCTION app.post_email_content_ok(c jsonb) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog
  AS $$
    SELECT jsonb_typeof(c) = 'object'
      AND pg_column_size(c) <= 32768
      AND (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(c) k)
          = ARRAY['button', 'heading', 'paragraphs', 'signoff']
      AND app.mail_text_ok(c -> 'heading', 120, false)
      AND app.mail_text_ok(c -> 'signoff', 120, false)
      AND jsonb_typeof(c -> 'paragraphs') = 'array'
      AND jsonb_array_length(c -> 'paragraphs') BETWEEN 1 AND 8
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(c -> 'paragraphs') p
        WHERE jsonb_typeof(p) IS DISTINCT FROM 'array'
          OR jsonb_array_length(p) NOT BETWEEN 1 AND 40)
      AND NOT EXISTS (
        SELECT 1
          FROM jsonb_array_elements(c -> 'paragraphs') p,
               jsonb_array_elements(p) r
        WHERE jsonb_typeof(r) IS DISTINCT FROM 'object'
          OR EXISTS (SELECT 1 FROM jsonb_object_keys(r) k
                     WHERE k NOT IN ('text', 'bold', 'href'))
          OR NOT app.mail_text_ok(r -> 'text', 1000, true)
          OR char_length(r ->> 'text') = 0
          OR (r ? 'bold' AND r -> 'bold' IS DISTINCT FROM 'true'::jsonb)
          OR (r ? 'href' AND NOT app.mail_url_ok(r -> 'href')))
      AND (jsonb_typeof(c -> 'button') = 'null' OR (
        jsonb_typeof(c -> 'button') = 'object'
        AND (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(c -> 'button') k)
            = ARRAY['label', 'url']
        AND app.mail_text_ok(c -> 'button' -> 'label', 40, false)
        AND btrim(c -> 'button' ->> 'label') <> ''
        AND app.mail_url_ok(c -> 'button' -> 'url')))
      AND char_length(c ->> 'heading') + char_length(c ->> 'signoff')
          + coalesce(char_length(c -> 'button' ->> 'label'), 0)
          + (SELECT coalesce(sum(char_length(r ->> 'text')), 0)
               FROM jsonb_array_elements(c -> 'paragraphs') p,
                    jsonb_array_elements(p) r) <= 4000
  $$;

REVOKE ALL ON FUNCTION app.mail_fill_ins_ok(text), app.mail_url_ok(jsonb),
  app.mail_text_ok(jsonb, int, boolean), app.post_email_content_ok(jsonb)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.mail_fill_ins_ok(text), app.mail_url_ok(jsonb),
  app.mail_text_ok(jsonb, int, boolean), app.post_email_content_ok(jsonb)
  TO app_user;

ALTER TABLE "post_event_emails"
  ADD CONSTRAINT "post_event_emails_kind_known" CHECK (kind IN ('thank_you', 'missed')),
  ADD CONSTRAINT "post_event_emails_subject_ok" CHECK (
    subject = btrim(subject) AND char_length(subject) BETWEEN 1 AND 150
    AND subject !~ '[\x01-\x1f\x7f]' AND app.mail_fill_ins_ok(subject)),
  ADD CONSTRAINT "post_event_emails_content_ok" CHECK (app.post_email_content_ok(content));

-- Who made it and who changed it last, and when, from the database.
CREATE FUNCTION app.stamp_post_event_email() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.created_at := now();
    NEW.created_by_id := app.current_user_id();
  ELSE
    NEW.created_at := OLD.created_at;
    NEW.created_by_id := OLD.created_by_id;
    -- The job marking it sent is not an edit.
    IF NEW.subject IS NOT DISTINCT FROM OLD.subject
       AND NEW.content IS NOT DISTINCT FROM OLD.content
       AND NEW.send_at IS NOT DISTINCT FROM OLD.send_at THEN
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

CREATE TRIGGER post_event_emails_stamp
  BEFORE INSERT OR UPDATE ON "post_event_emails"
  FOR EACH ROW EXECUTE FUNCTION app.stamp_post_event_email();

REVOKE ALL ON FUNCTION app.stamp_post_event_email() FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- Who got it: one row per guest per email, so nobody gets it twice, and the
-- report counts delivered and bounced from Resend's webhook. Tests go to
-- the organizer and aren't kept.
-- ---------------------------------------------------------------------------

CREATE TABLE "post_event_email_sends" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "email_id" uuid NOT NULL,
  "event_id" uuid NOT NULL,
  "registration_id" uuid NOT NULL,
  -- Where it went, as it was then.
  "address" text NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "sent_at" timestamptz,
  "attempts" smallint NOT NULL DEFAULT 0,
  "email_state" text,

  CONSTRAINT "post_event_email_sends_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "post_event_email_sends_email_fkey"
    FOREIGN KEY ("email_id", "event_id")
    REFERENCES "post_event_emails" ("id", "event_id") ON DELETE CASCADE,
  CONSTRAINT "post_event_email_sends_registration_fkey"
    FOREIGN KEY ("registration_id", "event_id")
    REFERENCES "registrations" ("id", "event_id") ON DELETE CASCADE,
  CONSTRAINT "post_event_email_sends_address_ok" CHECK (
    char_length(address) BETWEEN 3 AND 320),
  CONSTRAINT "post_event_email_sends_attempts_ok" CHECK (attempts BETWEEN 0 AND 10),
  CONSTRAINT "post_event_email_sends_state_known" CHECK (
    email_state IS NULL OR email_state IN ('sent', 'delivered', 'bounced', 'complained'))
);

CREATE UNIQUE INDEX "post_event_email_sends_once"
  ON "post_event_email_sends" ("email_id", "registration_id");
CREATE INDEX "post_event_email_sends_registration_idx"
  ON "post_event_email_sends" ("registration_id", "event_id");
-- The job's retries: the ones not sent yet.
CREATE INDEX "post_event_email_sends_unsent_idx"
  ON "post_event_email_sends" ("email_id") WHERE sent_at IS NULL;

-- ---------------------------------------------------------------------------
-- Unsubscribes: a guest who opts out of an event's optional emails (the
-- link in their footer) is skipped by them. Passes and other required
-- emails still go. Kept by address, lower case.
-- ---------------------------------------------------------------------------

CREATE TABLE "event_email_optouts" (
  "event_id" uuid NOT NULL,
  "address" text NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT "event_email_optouts_pkey" PRIMARY KEY ("event_id", "address"),
  CONSTRAINT "event_email_optouts_event_fkey" FOREIGN KEY ("event_id")
    REFERENCES "events" ("id") ON DELETE CASCADE,
  CONSTRAINT "event_email_optouts_address_ok" CHECK (
    address = lower(btrim(address)) AND char_length(address) BETWEEN 3 AND 320)
);

-- The unsubscribe link's one write. The app checks the link's signature
-- before calling it; anyone may unsubscribe an address only with a link
-- the server signed for it.
CREATE FUNCTION app.event_email_optout(p_event uuid, p_address text)
  RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    INSERT INTO public.event_email_optouts (event_id, address)
    SELECT e.id, lower(btrim(p_address))
      FROM public.events e
     WHERE e.id = p_event
       AND char_length(btrim(p_address)) BETWEEN 3 AND 320
    ON CONFLICT DO NOTHING
  $$;

REVOKE ALL ON FUNCTION app.event_email_optout(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.event_email_optout(uuid, text) TO app_user;

-- ---------------------------------------------------------------------------
-- Who may do what
--
-- The organizer's work, as certificates: those who manage the event read
-- and change the emails, and read who got them and who opted out.
-- Volunteers and guests don't. Only the job writes the sends.
-- ---------------------------------------------------------------------------

ALTER TABLE "post_event_emails" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "post_event_email_sends" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "event_email_optouts" ENABLE ROW LEVEL SECURITY;

GRANT SELECT ON "post_event_emails" TO app_user;
-- Prisma names every column with a default on insert.
GRANT INSERT (event_id, kind, subject, content, send_at, created_at, updated_at)
  ON "post_event_emails" TO app_user;
GRANT UPDATE (subject, content, send_at, updated_at)
  ON "post_event_emails" TO app_user;
GRANT SELECT ON "post_event_email_sends" TO app_user;
GRANT SELECT ON "event_email_optouts" TO app_user;

CREATE POLICY post_event_emails_select ON "post_event_emails"
  FOR SELECT TO app_user USING (app.manages_event(event_id));
CREATE POLICY post_event_emails_insert ON "post_event_emails"
  FOR INSERT TO app_user WITH CHECK (app.manages_event(event_id));
CREATE POLICY post_event_emails_update ON "post_event_emails"
  FOR UPDATE TO app_user
  USING (app.manages_event(event_id))
  WITH CHECK (app.manages_event(event_id));
CREATE POLICY post_event_email_sends_select ON "post_event_email_sends"
  FOR SELECT TO app_user USING (app.manages_event(event_id));
CREATE POLICY event_email_optouts_select ON "event_email_optouts"
  FOR SELECT TO app_user USING (app.manages_event(event_id));

-- ---------------------------------------------------------------------------
-- The sending job's role (app/api/post-event-emails/run).
-- ---------------------------------------------------------------------------

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_event_mail') THEN
    CREATE ROLE app_event_mail NOLOGIN;
  END IF;
END
$$;

GRANT app_event_mail TO CURRENT_USER;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_login') THEN
    GRANT app_event_mail TO app_login WITH INHERIT FALSE, SET TRUE, ADMIN FALSE;
  END IF;
END
$$;
GRANT USAGE ON SCHEMA app TO app_event_mail;
GRANT EXECUTE ON FUNCTION app.current_user_id() TO app_event_mail;
-- The table's checks run again when the job marks one sent.
GRANT EXECUTE ON FUNCTION app.mail_fill_ins_ok(text), app.mail_url_ok(jsonb),
  app.mail_text_ok(jsonb, int, boolean), app.post_email_content_ok(jsonb)
  TO app_event_mail;
GRANT EXECUTE ON FUNCTION app.certificate_issuer(uuid) TO app_event_mail;

GRANT SELECT (id, event_id, kind, subject, content, send_at, first_sent_at)
  ON "post_event_emails" TO app_event_mail;
GRANT UPDATE (first_sent_at) ON "post_event_emails" TO app_event_mail;
GRANT SELECT (id, title, slug, status, starts_at, ends_at, time_zone, logo_path)
  ON "events" TO app_event_mail;
GRANT SELECT (id, event_id, status, attendee_name, attendee_email)
  ON "registrations" TO app_event_mail;
GRANT SELECT (registration_id, event_id) ON "check_ins" TO app_event_mail;
GRANT SELECT (event_id, address) ON "event_email_optouts" TO app_event_mail;
GRANT SELECT ON "post_event_email_sends" TO app_event_mail;
GRANT INSERT (email_id, event_id, registration_id, address, created_at, attempts)
  ON "post_event_email_sends" TO app_event_mail;
GRANT UPDATE (sent_at, attempts, email_state)
  ON "post_event_email_sends" TO app_event_mail;

CREATE POLICY post_event_emails_job ON "post_event_emails"
  FOR SELECT TO app_event_mail USING (true);
CREATE POLICY post_event_emails_job_sent ON "post_event_emails"
  FOR UPDATE TO app_event_mail USING (true) WITH CHECK (true);
CREATE POLICY events_event_mail_job ON "events"
  FOR SELECT TO app_event_mail USING (true);
CREATE POLICY registrations_event_mail_job ON "registrations"
  FOR SELECT TO app_event_mail USING (true);
CREATE POLICY check_ins_event_mail_job ON "check_ins"
  FOR SELECT TO app_event_mail USING (true);
CREATE POLICY event_email_optouts_job ON "event_email_optouts"
  FOR SELECT TO app_event_mail USING (true);
CREATE POLICY post_event_email_sends_job_select ON "post_event_email_sends"
  FOR SELECT TO app_event_mail USING (true);
CREATE POLICY post_event_email_sends_job_insert ON "post_event_email_sends"
  FOR INSERT TO app_event_mail WITH CHECK (true);
CREATE POLICY post_event_email_sends_job_update ON "post_event_email_sends"
  FOR UPDATE TO app_event_mail USING (true) WITH CHECK (true);

-- ---------------------------------------------------------------------------
-- Resend's webhook: one of these emails delivered, bounced or reported as
-- spam, found by the send id it was tagged with.
-- ---------------------------------------------------------------------------

CREATE FUNCTION app.record_post_event_mail(p_send uuid, p_state text)
  RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    UPDATE public.post_event_email_sends
       SET email_state = p_state
     WHERE id = p_send
       AND p_state IN ('delivered', 'bounced', 'complained')
       -- A bounce or complaint is the last word; delivered never undoes it.
       AND (p_state <> 'delivered'
            OR email_state IS NULL OR email_state = 'sent')
  $$;

REVOKE ALL ON FUNCTION app.record_post_event_mail(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_post_event_mail(uuid, text)
  TO app_mail_reports;

-- Supabase's API roles get nothing, as with every other table.
DO $$
DECLARE
  r text;
  t text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      FOREACH t IN ARRAY ARRAY['post_event_emails', 'post_event_email_sends',
                               'event_email_optouts'] LOOP
        EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I', t, r);
      END LOOP;
    END IF;
  END LOOP;
END
$$;
