-- Feedback (Post Event): a 1–5 rating and an optional comment from guests
-- who were checked in. It is asked inside the thank-you email, when the
-- organizer turns on "Ask for a rating"; there is no feedback email of its
-- own. One answer per guest, which they may change for 30 days after the
-- email reached them.
--
-- Guests answer without signing in, through a link the server signed for
-- them; the app checks the signature, then calls app.save_event_feedback,
-- the table's only write. Organizers read it only through the functions
-- below, which show a guest's name beside a comment and never beside a
-- bare rating (the user's rule: a rating alone is anonymous).

-- ---------------------------------------------------------------------------
-- The switch, and which emails carried the question.
-- ---------------------------------------------------------------------------

ALTER TABLE "post_event_emails"
  ADD COLUMN "ask_rating" BOOLEAN NOT NULL DEFAULT false,
  ADD CONSTRAINT "post_event_emails_rating_thank_you" CHECK (
    NOT ask_rating OR kind = 'thank_you');

-- Set by the job as it sends: this guest's email asked for a rating. Only
-- they may answer, so an email sent before the switch was on, or after it
-- was turned off, is never counted as asked.
ALTER TABLE "post_event_email_sends"
  ADD COLUMN "with_rating" BOOLEAN NOT NULL DEFAULT false;

-- Turning the switch on or off is an edit, stamped like the words.
CREATE OR REPLACE FUNCTION app.stamp_post_event_email() RETURNS trigger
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
       AND NEW.send_at IS NOT DISTINCT FROM OLD.send_at
       AND NEW.ask_rating IS NOT DISTINCT FROM OLD.ask_rating THEN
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

GRANT INSERT (ask_rating) ON "post_event_emails" TO app_user;
GRANT UPDATE (ask_rating) ON "post_event_emails" TO app_user;
GRANT SELECT (ask_rating) ON "post_event_emails" TO app_event_mail;
GRANT UPDATE (with_rating) ON "post_event_email_sends" TO app_event_mail;

-- ---------------------------------------------------------------------------
-- The answers.
-- ---------------------------------------------------------------------------

CREATE TABLE "event_feedback" (
  "registration_id" uuid NOT NULL,
  "event_id" uuid NOT NULL,
  "rating" smallint NOT NULL,
  -- Trimmed; null when they wrote nothing.
  "comment" text,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT "event_feedback_pkey" PRIMARY KEY ("registration_id"),
  CONSTRAINT "event_feedback_registration_fkey"
    FOREIGN KEY ("registration_id", "event_id")
    REFERENCES "registrations" ("id", "event_id") ON DELETE CASCADE,
  CONSTRAINT "event_feedback_rating_ok" CHECK (rating BETWEEN 1 AND 5),
  CONSTRAINT "event_feedback_comment_ok" CHECK (
    comment IS NULL OR (
      comment = btrim(comment)
      AND char_length(comment) BETWEEN 1 AND 1000
      AND comment !~ '[\x01-\x09\x0b-\x1f\x7f]'))
);

-- The totals, and the comments newest first.
CREATE INDEX "event_feedback_event_idx" ON "event_feedback" ("event_id", "rating");
CREATE INDEX "event_feedback_comments_idx"
  ON "event_feedback" ("event_id", "updated_at" DESC, "registration_id" DESC)
  WHERE comment IS NOT NULL;

ALTER TABLE "event_feedback" ENABLE ROW LEVEL SECURITY;
-- No grants and no policies: every read and write goes through the
-- functions below.

-- The guests the event's thank-you asked, within the last 30 days (`open`)
-- or ever. The newest send counts.
CREATE FUNCTION app.feedback_asked_at(p_event uuid, p_registration uuid)
  RETURNS timestamptz
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT max(s.sent_at)
      FROM public.post_event_email_sends s
      JOIN public.post_event_emails m
        ON m.id = s.email_id AND m.event_id = s.event_id
     WHERE s.event_id = p_event AND s.registration_id = p_registration
       AND m.kind = 'thank_you' AND s.with_rating AND s.sent_at IS NOT NULL
  $$;

-- What the guest's page shows: the event, their name, their answer so far,
-- and whether they may still answer. Nothing for a link that names no
-- confirmed guest of that event.
CREATE FUNCTION app.feedback_form(p_event uuid, p_registration uuid)
  RETURNS TABLE (event_title text, guest_name text, rating smallint,
                 comment text, asked boolean, open boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT e.title, r.attendee_name, f.rating, f.comment,
           a.at IS NOT NULL,
           a.at IS NOT NULL AND a.at > now() - interval '30 days'
             AND EXISTS (SELECT 1 FROM public.check_ins c
                          WHERE c.registration_id = r.id AND c.event_id = r.event_id)
      FROM public.registrations r
      JOIN public.events e ON e.id = r.event_id
      LEFT JOIN public.event_feedback f ON f.registration_id = r.id
      CROSS JOIN LATERAL (SELECT app.feedback_asked_at(r.event_id, r.id) AS at) a
     WHERE r.id = p_registration AND r.event_id = p_event
       AND r.status = 'confirmed'
  $$;

-- The one write: saves or changes the guest's answer while they may still
-- answer (confirmed, checked in, asked in the last 30 days). Returns false,
-- saving nothing, otherwise.
CREATE FUNCTION app.save_event_feedback(p_event uuid, p_registration uuid,
    p_rating smallint, p_comment text)
  RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF NOT coalesce((SELECT f.open FROM app.feedback_form(p_event, p_registration) f), false) THEN
    RETURN false;
  END IF;
  INSERT INTO public.event_feedback AS f
      (registration_id, event_id, rating, comment)
    VALUES (p_registration, p_event, p_rating, nullif(btrim(p_comment), ''))
  ON CONFLICT (registration_id) DO UPDATE
    SET rating = EXCLUDED.rating,
        comment = EXCLUDED.comment,
        updated_at = now();
  RETURN true;
END
$$;

-- The organizer's totals: how many were asked, and how many gave each
-- rating. Nothing for anyone who doesn't manage the event.
CREATE FUNCTION app.event_feedback_totals(p_event uuid)
  RETURNS TABLE (asked bigint, r1 bigint, r2 bigint, r3 bigint, r4 bigint,
                 r5 bigint, comments bigint)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT
      (SELECT count(DISTINCT s.registration_id)
         FROM public.post_event_email_sends s
         JOIN public.post_event_emails m
           ON m.id = s.email_id AND m.event_id = s.event_id
        WHERE s.event_id = p_event AND m.kind = 'thank_you'
          AND s.with_rating AND s.sent_at IS NOT NULL),
      count(*) FILTER (WHERE f.rating = 1),
      count(*) FILTER (WHERE f.rating = 2),
      count(*) FILTER (WHERE f.rating = 3),
      count(*) FILTER (WHERE f.rating = 4),
      count(*) FILTER (WHERE f.rating = 5),
      count(f.comment)
      FROM public.event_feedback f
     WHERE f.event_id = p_event AND app.manages_event(p_event)
    HAVING app.manages_event(p_event)
  $$;

-- The comments, newest first, each with the guest's name: a page of at most
-- 200, after the last one shown (its time and id) when given. A commented
-- answer is not anonymous, so its id may be the page's place-keeper.
CREATE FUNCTION app.event_feedback_comments(p_event uuid,
    p_before timestamptz DEFAULT NULL, p_before_id uuid DEFAULT NULL,
    p_limit int DEFAULT 50)
  RETURNS TABLE (id uuid, guest_name text, rating smallint, comment text,
                 updated_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT f.registration_id, r.attendee_name, f.rating, f.comment, f.updated_at
      FROM public.event_feedback f
      JOIN public.registrations r
        ON r.id = f.registration_id AND r.event_id = f.event_id
     WHERE f.event_id = p_event AND f.comment IS NOT NULL
       AND (p_before IS NULL
            OR (f.updated_at, f.registration_id)
               < (p_before, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
       AND app.manages_event(p_event)
     ORDER BY f.updated_at DESC, f.registration_id DESC
     LIMIT least(greatest(coalesce(p_limit, 50), 1), 200)
  $$;

-- Every answer, for the organizer's CSV: newest first, the name only beside
-- a comment, as on the page. At most 50,000.
CREATE FUNCTION app.event_feedback_answers(p_event uuid)
  RETURNS TABLE (guest_name text, rating smallint, comment text,
                 updated_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT CASE WHEN f.comment IS NOT NULL THEN r.attendee_name END,
           f.rating, f.comment, f.updated_at
      FROM public.event_feedback f
      JOIN public.registrations r
        ON r.id = f.registration_id AND r.event_id = f.event_id
     WHERE f.event_id = p_event AND app.manages_event(p_event)
     ORDER BY f.updated_at DESC, f.registration_id DESC
     LIMIT 50000
  $$;

-- The signed-in guest's tickets they may still rate (asked in the last 30
-- days, checked in), for the "Rate this event" link in My tickets; `rated`
-- once they have answered. Only for the person the transaction runs as.
CREATE FUNCTION app.my_feedback_asks()
  RETURNS TABLE (registration_id uuid, event_id uuid, rated boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT r.id, r.event_id,
           EXISTS (SELECT 1 FROM public.event_feedback f
                    WHERE f.registration_id = r.id)
      FROM public.registrations r
     WHERE r.user_id = app.current_user_id()
       AND r.status = 'confirmed'
       AND app.feedback_asked_at(r.event_id, r.id) > now() - interval '30 days'
       AND EXISTS (SELECT 1 FROM public.check_ins c
                    WHERE c.registration_id = r.id AND c.event_id = r.event_id)
  $$;

REVOKE ALL ON FUNCTION app.feedback_asked_at(uuid, uuid),
  app.feedback_form(uuid, uuid),
  app.save_event_feedback(uuid, uuid, smallint, text),
  app.event_feedback_totals(uuid),
  app.event_feedback_comments(uuid, timestamptz, uuid, int),
  app.event_feedback_answers(uuid),
  app.my_feedback_asks()
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.feedback_form(uuid, uuid),
  app.save_event_feedback(uuid, uuid, smallint, text),
  app.event_feedback_totals(uuid),
  app.event_feedback_comments(uuid, timestamptz, uuid, int),
  app.event_feedback_answers(uuid),
  app.my_feedback_asks()
  TO app_user;

-- Supabase's API roles get nothing, as with every other table.
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.event_feedback FROM %I', r);
    END IF;
  END LOOP;
END
$$;
