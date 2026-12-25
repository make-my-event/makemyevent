-- Name fixes on issued certificates (Accredible's and Certifier's pattern).
-- The guest, signed in with the email the certificate went to, asks for the
-- name to be corrected; the event's organizers approve or decline, or
-- change it themselves. Approving changes the same certificate: same ID,
-- same link, so a LinkedIn entry keeps working. The guest list keeps the
-- name they registered with. One small typo is approved at once, once.
--
-- Every write goes through the functions below, never straight to the
-- table, so a guest can only ever ask about their own certificate and only
-- an organizer decides. Each ask and decision goes in the audit log.

CREATE TABLE "certificate_name_fixes" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "issue_id" uuid NOT NULL,
  "event_id" uuid NOT NULL,
  "certificate_id" uuid NOT NULL,
  "old_name" text NOT NULL,
  "new_name" text NOT NULL,
  -- The guest's words on why, if any; the organizer's note on a decline.
  "reason" text,
  "note" text,
  -- pending: waiting for the organizer. auto: a small typo, approved at
  -- once. approved / declined: the organizer's answer. changed: the
  -- organizer corrected it unasked.
  "state" text NOT NULL,
  "asked_by_id" uuid,
  "asked_at" timestamptz NOT NULL DEFAULT clock_timestamp(),
  "decided_by_id" uuid,
  "decided_at" timestamptz,

  CONSTRAINT "certificate_name_fixes_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "certificate_name_fixes_issue_id_fkey" FOREIGN KEY ("issue_id")
    REFERENCES "certificate_issues" ("id") ON DELETE CASCADE,
  CONSTRAINT "certificate_name_fixes_asked_by_id_fkey" FOREIGN KEY ("asked_by_id")
    REFERENCES "users" ("id") ON DELETE SET NULL,
  CONSTRAINT "certificate_name_fixes_decided_by_id_fkey" FOREIGN KEY ("decided_by_id")
    REFERENCES "users" ("id") ON DELETE SET NULL,
  CONSTRAINT "certificate_name_fixes_state"
    CHECK (state IN ('pending', 'auto', 'approved', 'declined', 'changed')),
  CONSTRAINT "certificate_name_fixes_decided"
    CHECK ((state = 'pending') = (decided_at IS NULL)),
  CONSTRAINT "certificate_name_fixes_lengths"
    CHECK (length(btrim(new_name)) BETWEEN 1 AND 80
       AND length(old_name) BETWEEN 1 AND 80
       AND new_name <> old_name
       AND (reason IS NULL OR length(reason) BETWEEN 1 AND 300)
       AND (note IS NULL OR length(note) BETWEEN 1 AND 300))
);

-- One open request per certificate at a time.
CREATE UNIQUE INDEX "certificate_name_fixes_one_pending"
  ON "certificate_name_fixes" ("issue_id") WHERE state = 'pending';
CREATE INDEX "certificate_name_fixes_issue"
  ON "certificate_name_fixes" ("issue_id", "asked_at" DESC);
-- The badge and the report's list: open requests by event.
CREATE INDEX "certificate_name_fixes_open"
  ON "certificate_name_fixes" ("event_id", "certificate_id") WHERE state = 'pending';
-- For a user's account being deleted (SET NULL).
CREATE INDEX "certificate_name_fixes_asked_by" ON "certificate_name_fixes" ("asked_by_id");
CREATE INDEX "certificate_name_fixes_decided_by" ON "certificate_name_fixes" ("decided_by_id");

ALTER TABLE "certificate_name_fixes" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "certificate_name_fixes" FROM PUBLIC;
GRANT SELECT ON "certificate_name_fixes" TO app_user;
CREATE POLICY certificate_name_fixes_select ON "certificate_name_fixes"
  FOR SELECT TO app_user USING (app.manages_event(event_id));

-- ---------------------------------------------------------------------------
-- Letters changed between two names: the small-typo test.
-- ---------------------------------------------------------------------------

CREATE FUNCTION app.edit_distance(a text, b text) RETURNS int
  LANGUAGE plpgsql IMMUTABLE STRICT
  SET search_path = pg_catalog
  AS $$
DECLARE
  la int := length(a);
  lb int := length(b);
  prev int[];
  cur int[];
  i int;
  j int;
BEGIN
  IF la > 200 OR lb > 200 THEN RETURN greatest(la, lb); END IF;
  IF la = 0 THEN RETURN lb; END IF;
  IF lb = 0 THEN RETURN la; END IF;
  prev := array(SELECT generate_series(0, lb));
  FOR i IN 1..la LOOP
    cur := array[i] || array_fill(0, array[lb]);
    FOR j IN 1..lb LOOP
      cur[j + 1] := least(
        prev[j + 1] + 1,
        cur[j] + 1,
        prev[j] + CASE WHEN substr(a, i, 1) = substr(b, j, 1) THEN 0 ELSE 1 END);
    END LOOP;
    prev := cur;
  END LOOP;
  RETURN prev[lb + 1];
END
$$;

REVOKE ALL ON FUNCTION app.edit_distance(text, text) FROM PUBLIC;

-- A name as it is printed: spaces collapsed, trimmed; null if it is empty,
-- too long or has control characters.
CREATE FUNCTION app.certificate_name_clean(p_name text) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog
  AS $$
    SELECT CASE
      WHEN p_name IS NULL OR p_name ~ '[[:cntrl:]]' THEN NULL
      WHEN length(btrim(regexp_replace(p_name, '\s+', ' ', 'g'))) BETWEEN 1 AND 80
        THEN btrim(regexp_replace(p_name, '\s+', ' ', 'g'))
    END
  $$;

REVOKE ALL ON FUNCTION app.certificate_name_clean(text) FROM PUBLIC;

-- Puts a name on a certificate: the name column and the printed value.
CREATE FUNCTION app.certificate_rename(p_issue uuid, p_name text) RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, public
  AS $$
    UPDATE public.certificate_issues
       SET name = p_name,
           printed = jsonb_set(printed, '{guest_name}', to_jsonb(p_name), true)
     WHERE id = p_issue
  $$;

REVOKE ALL ON FUNCTION app.certificate_rename(uuid, text) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- The guest
-- ---------------------------------------------------------------------------

-- Whether the person signed in is the one the certificate was sent to, and
-- the latest fix: theirs, or the organizer's own change since. Nothing for anyone else: the page is shareable.
CREATE FUNCTION app.my_certificate_name_fix(p_issue uuid)
  RETURNS TABLE (state text, new_name text, note text,
    asked_at timestamptz, decided_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT f.state, f.new_name, f.note, f.asked_at, f.decided_at
      FROM public.certificate_issues i
      JOIN public.users u ON u.id = app.current_user_id()
      LEFT JOIN LATERAL (
        SELECT * FROM public.certificate_name_fixes f
         WHERE f.issue_id = i.id
         ORDER BY f.asked_at DESC, (f.state = 'pending') DESC LIMIT 1
      ) f ON true
     WHERE i.id = p_issue AND NOT i.is_test
       AND lower(u.email) = lower(i.email)
  $$;

-- The guest asks. Returns 'auto' when it went through at once, 'pending'
-- when it waits for the organizer. Refusals are named exceptions the page
-- turns into words.
CREATE FUNCTION app.ask_certificate_name(p_issue uuid, p_name text, p_reason text)
  RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  me uuid := app.current_user_id();
  issue public.certificate_issues%ROWTYPE;
  clean text := app.certificate_name_clean(p_name);
  why text := nullif(btrim(regexp_replace(coalesce(p_reason, ''), '\s+', ' ', 'g')), '');
  distance int;
  outcome text;
  fix uuid;
BEGIN
  SELECT i.* INTO issue FROM public.certificate_issues i
    JOIN public.users u ON u.id = me
   WHERE i.id = p_issue AND NOT i.is_test AND lower(u.email) = lower(i.email)
   FOR UPDATE OF i;
  IF NOT FOUND THEN RAISE EXCEPTION 'name_fix_not_yours'; END IF;
  IF issue.revoked_at IS NOT NULL THEN RAISE EXCEPTION 'name_fix_revoked'; END IF;
  IF clean IS NULL THEN RAISE EXCEPTION 'name_fix_bad_name'; END IF;
  IF why IS NOT NULL AND (length(why) > 300 OR why ~ '[[:cntrl:]]') THEN
    RAISE EXCEPTION 'name_fix_bad_reason';
  END IF;
  IF clean = issue.name THEN RAISE EXCEPTION 'name_fix_same'; END IF;
  IF EXISTS (SELECT 1 FROM public.certificate_name_fixes
              WHERE issue_id = p_issue AND state = 'pending') THEN
    RAISE EXCEPTION 'name_fix_waiting';
  END IF;
  IF (SELECT count(*) FROM public.certificate_name_fixes
       WHERE issue_id = p_issue AND state <> 'changed') >= 5 THEN
    RAISE EXCEPTION 'name_fix_too_many';
  END IF;

  distance := app.edit_distance(issue.name, clean);
  outcome := CASE
    WHEN distance <= 2 AND distance * 2 < length(issue.name)
     AND NOT EXISTS (SELECT 1 FROM public.certificate_name_fixes
                      WHERE issue_id = p_issue AND state = 'auto')
    THEN 'auto' ELSE 'pending' END;

  INSERT INTO public.certificate_name_fixes
    (issue_id, event_id, certificate_id, old_name, new_name, reason, state,
     asked_by_id, decided_at)
  VALUES (p_issue, issue.event_id, issue.certificate_id, issue.name, clean, why,
          outcome, me, CASE WHEN outcome = 'auto' THEN now() END)
  RETURNING id INTO fix;

  IF outcome = 'auto' THEN
    PERFORM app.certificate_rename(p_issue, clean);
  END IF;

  INSERT INTO public.audit_log (event_id, action, target_id, details)
  VALUES (issue.event_id,
          CASE WHEN outcome = 'auto' THEN 'certificate.name_auto'
               ELSE 'certificate.name_ask' END,
          p_issue::text,
          jsonb_build_object('fix', fix, 'name', jsonb_build_array(issue.name, clean)));
  RETURN outcome;
END
$$;

-- ---------------------------------------------------------------------------
-- The organizer
-- ---------------------------------------------------------------------------

-- Approve or decline an open request. Returns the certificate's id.
CREATE FUNCTION app.decide_certificate_name(p_fix uuid, p_approve boolean, p_note text)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  fix public.certificate_name_fixes%ROWTYPE;
  issue public.certificate_issues%ROWTYPE;
  why text := nullif(btrim(regexp_replace(coalesce(p_note, ''), '\s+', ' ', 'g')), '');
BEGIN
  SELECT * INTO fix FROM public.certificate_name_fixes WHERE id = p_fix FOR UPDATE;
  IF NOT FOUND OR NOT coalesce(app.manages_event(fix.event_id), false) THEN
    RAISE EXCEPTION 'name_fix_not_found';
  END IF;
  IF fix.state <> 'pending' THEN RAISE EXCEPTION 'name_fix_answered'; END IF;
  IF why IS NOT NULL AND (length(why) > 300 OR why ~ '[[:cntrl:]]') THEN
    RAISE EXCEPTION 'name_fix_bad_reason';
  END IF;
  SELECT * INTO issue FROM public.certificate_issues WHERE id = fix.issue_id FOR UPDATE;
  IF p_approve AND issue.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'name_fix_revoked';
  END IF;

  UPDATE public.certificate_name_fixes
     SET state = CASE WHEN p_approve THEN 'approved' ELSE 'declined' END,
         note = CASE WHEN p_approve THEN NULL ELSE why END,
         decided_by_id = app.current_user_id(),
         decided_at = now()
   WHERE id = p_fix;
  IF p_approve THEN
    PERFORM app.certificate_rename(fix.issue_id, fix.new_name);
  END IF;

  INSERT INTO public.audit_log (event_id, action, target_id, details)
  VALUES (fix.event_id,
          CASE WHEN p_approve THEN 'certificate.name_approve'
               ELSE 'certificate.name_decline' END,
          fix.issue_id::text,
          jsonb_build_object('fix', p_fix,
            'name', jsonb_build_array(issue.name, fix.new_name)));
  RETURN fix.issue_id;
END
$$;

-- The organizer corrects a name unasked. Refused while the guest's own
-- request waits: answer that instead.
CREATE FUNCTION app.change_certificate_name(p_issue uuid, p_name text)
  RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  issue public.certificate_issues%ROWTYPE;
  clean text := app.certificate_name_clean(p_name);
BEGIN
  SELECT * INTO issue FROM public.certificate_issues WHERE id = p_issue FOR UPDATE;
  IF NOT FOUND OR issue.is_test
     OR NOT coalesce(app.manages_event(issue.event_id), false) THEN
    RAISE EXCEPTION 'name_fix_not_found';
  END IF;
  IF issue.revoked_at IS NOT NULL THEN RAISE EXCEPTION 'name_fix_revoked'; END IF;
  IF clean IS NULL THEN RAISE EXCEPTION 'name_fix_bad_name'; END IF;
  IF clean = issue.name THEN RAISE EXCEPTION 'name_fix_same'; END IF;
  IF EXISTS (SELECT 1 FROM public.certificate_name_fixes
              WHERE issue_id = p_issue AND state = 'pending') THEN
    RAISE EXCEPTION 'name_fix_waiting';
  END IF;

  INSERT INTO public.certificate_name_fixes
    (issue_id, event_id, certificate_id, old_name, new_name, state,
     asked_by_id, decided_by_id, decided_at)
  VALUES (p_issue, issue.event_id, issue.certificate_id, issue.name, clean,
          'changed', app.current_user_id(), app.current_user_id(), now());
  PERFORM app.certificate_rename(p_issue, clean);

  INSERT INTO public.audit_log (event_id, action, target_id, details)
  VALUES (issue.event_id, 'certificate.name_change', p_issue::text,
          jsonb_build_object('name', jsonb_build_array(issue.name, clean)));
END
$$;

REVOKE ALL ON FUNCTION app.my_certificate_name_fix(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.ask_certificate_name(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.decide_certificate_name(uuid, boolean, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.change_certificate_name(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_certificate_name_fix(uuid),
  app.ask_certificate_name(uuid, text, text),
  app.decide_certificate_name(uuid, boolean, text),
  app.change_certificate_name(uuid, text)
  TO app_user;
