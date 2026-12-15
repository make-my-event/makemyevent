-- Bounce and spam reports (20261219140000_mail_reports): only the reports
-- role records one, once per webhook id; a sender is paused past 2 spam
-- reports above 0.08% or 3 hard bounces above 4% of its invite emails, and
-- then can't claim more; only a platform admin resumes it, after which its
-- rates start afresh. Both are in the audit log. Rolled back.
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-0000000000a1', 'mr-owner@test.local', 'Owner'),
  ('aaaaaaaa-0000-4000-8000-0000000000a2', 'mr-staff@test.local', 'Staff'),
  ('aaaaaaaa-0000-4000-8000-0000000000a3', 'mr-host@test.local', 'Host');
INSERT INTO platform_admins (user_id) VALUES
  ('aaaaaaaa-0000-4000-8000-0000000000a2');
INSERT INTO organizations (id, owner_user_id, handle, name) VALUES
  ('dddddddd-0000-4000-8000-0000000000a1', 'aaaaaaaa-0000-4000-8000-0000000000a1',
   'mr-check-org', 'Reports check');
INSERT INTO events (id, host_user_id, organization_id, slug, title) VALUES
  ('bbbbbbbb-0000-4000-8000-0000000000a1', 'aaaaaaaa-0000-4000-8000-0000000000a1',
   'dddddddd-0000-4000-8000-0000000000a1', 'mr-check-org-event', 'Org event'),
  ('bbbbbbbb-0000-4000-8000-0000000000a2', 'aaaaaaaa-0000-4000-8000-0000000000a3',
   NULL, 'mr-check-own-event', 'Own event');
-- 100 invite emails sent by the organization (10 this week), 10 by the host.
INSERT INTO invite_mail_sends (organization_id, event_id, sent, at) VALUES
  ('dddddddd-0000-4000-8000-0000000000a1', 'bbbbbbbb-0000-4000-8000-0000000000a1',
   45, now() - interval '10 days'),
  ('dddddddd-0000-4000-8000-0000000000a1', 'bbbbbbbb-0000-4000-8000-0000000000a1',
   45, now() - interval '9 days'),
  ('dddddddd-0000-4000-8000-0000000000a1', 'bbbbbbbb-0000-4000-8000-0000000000a1',
   10, now() - interval '1 day');
INSERT INTO invite_mail_sends (host_user_id, event_id, sent) VALUES
  ('aaaaaaaa-0000-4000-8000-0000000000a3', 'bbbbbbbb-0000-4000-8000-0000000000a2', 10);

CREATE FUNCTION pg_temp.expect(what text, got text, wanted text) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  IF got IS DISTINCT FROM wanted THEN
    RAISE EXCEPTION '%: got %, wanted %', what, got, wanted;
  END IF;
END
$$;

CREATE FUNCTION pg_temp.try(statement text) RETURNS text
  LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE statement;
  RETURN 'ok';
EXCEPTION
  WHEN insufficient_privilege THEN RETURN 'denied';
  WHEN raise_exception OR invalid_parameter_value THEN RETURN SQLERRM;
END
$$;

CREATE FUNCTION pg_temp.as_person(who text, aal text DEFAULT 'aal2') RETURNS void
  LANGUAGE sql AS $$
  SELECT set_config('app.user_id', who, true), set_config('app.aal', aal, true);
$$;

CREATE FUNCTION pg_temp.report(id text, kind text, org text, host text)
  RETURNS text LANGUAGE sql AS $$
  SELECT app.record_mail_report(id, kind, 're_' || id,
    CASE WHEN org IS NULL THEN 'bbbbbbbb-0000-4000-8000-0000000000a2'
         ELSE 'bbbbbbbb-0000-4000-8000-0000000000a1' END::uuid,
    org::uuid, host::uuid);
$$;

GRANT EXECUTE ON FUNCTION pg_temp.expect(text, text, text), pg_temp.try(text),
  pg_temp.as_person(text, text), pg_temp.report(text, text, text, text)
  TO app_user, app_mail_reports;

-- Signed-in people can't record a report or read the tables.
SET LOCAL ROLE app_user;
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000a1');
SELECT pg_temp.expect('user records', pg_temp.try($q$
  SELECT pg_temp.report('x1', 'complaint',
    'dddddddd-0000-4000-8000-0000000000a1', NULL)$q$), 'denied');
SELECT pg_temp.expect('user reads reports',
  pg_temp.try('SELECT * FROM mail_reports'), 'denied');
SELECT pg_temp.expect('user reads pauses',
  pg_temp.try('SELECT * FROM invite_mail_pauses'), 'denied');
SELECT pg_temp.expect('user lists pauses',
  pg_temp.try('SELECT * FROM app.admin_mail_pauses()'), 'denied');
RESET ROLE;

SELECT pg_temp.as_person('', '');
SET LOCAL ROLE app_mail_reports;
SELECT pg_temp.expect('reports role reads',
  pg_temp.try('SELECT * FROM mail_reports'), 'denied');
SELECT pg_temp.expect('sender required', pg_temp.try($q$
  SELECT app.record_mail_report('x0', 'bounce', NULL, NULL, NULL, NULL)$q$),
  'mail report: sender');

-- One spam report out of 100 is 1%, above 0.08%, but under the minimum 2.
SELECT pg_temp.expect('first complaint', pg_temp.report('c1', 'complaint',
  'dddddddd-0000-4000-8000-0000000000a1', NULL), 'recorded');
SELECT pg_temp.expect('retry is once', pg_temp.report('c1', 'complaint',
  'dddddddd-0000-4000-8000-0000000000a1', NULL), 'duplicate');
-- Two bounces out of 100 are under both the minimum and 4%.
SELECT pg_temp.expect('bounce 1', pg_temp.report('b1', 'bounce',
  'dddddddd-0000-4000-8000-0000000000a1', NULL), 'recorded');
SELECT pg_temp.expect('bounce 2', pg_temp.report('b2', 'bounce',
  'dddddddd-0000-4000-8000-0000000000a1', NULL), 'recorded');
-- The second spam report pauses it.
SELECT pg_temp.expect('second complaint', pg_temp.report('c2', 'complaint',
  'dddddddd-0000-4000-8000-0000000000a1', NULL), 'paused');
SELECT pg_temp.expect('already paused', pg_temp.report('c3', 'complaint',
  'dddddddd-0000-4000-8000-0000000000a1', NULL), 'recorded');

-- The host's own events: 3 bounces of 10 is 30%, above 4%.
SELECT pg_temp.expect('host bounce 1', pg_temp.report('h1', 'bounce', NULL,
  'aaaaaaaa-0000-4000-8000-0000000000a3'), 'recorded');
SELECT pg_temp.expect('host bounce 2', pg_temp.report('h2', 'bounce', NULL,
  'aaaaaaaa-0000-4000-8000-0000000000a3'), 'recorded');
SELECT pg_temp.expect('host bounce 3', pg_temp.report('h3', 'bounce', NULL,
  'aaaaaaaa-0000-4000-8000-0000000000a3'), 'paused');
RESET ROLE;

-- Paused: the organization's events can't claim invite emails.
SET LOCAL ROLE app_user;
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000a1');
SELECT pg_temp.expect('paused claim', pg_temp.try($q$
  SELECT app.claim_invite_mail('bbbbbbbb-0000-4000-8000-0000000000a1', 1)$q$),
  'invite mail: paused');
SELECT pg_temp.expect('allowance says paused', (SELECT paused::text FROM
  app.invite_mail_allowance('bbbbbbbb-0000-4000-8000-0000000000a1')), 'true');
SELECT pg_temp.expect('owner resumes', pg_temp.try($q$
  SELECT app.resume_invite_mail(1)$q$), 'denied');

-- The platform admin sees both and resumes the organization.
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000a2');
SELECT pg_temp.expect('listed', (SELECT string_agg(coalesce(handle,
  host_email) || ':' || reason || ':' || sent || '/' || bounces || '/' ||
  complaints, ',' ORDER BY handle NULLS LAST) FROM app.admin_mail_pauses()),
  'mr-check-org:complaints:100/2/2,mr-host@test.local:bounces:10/3/0');
SELECT pg_temp.expect('admin resumes', pg_temp.try(format(
  'SELECT app.resume_invite_mail(%s)', (SELECT id FROM app.admin_mail_pauses()
  WHERE handle = 'mr-check-org'))), 'ok');
SELECT pg_temp.expect('resumed twice', pg_temp.try(format(
  'SELECT app.resume_invite_mail(%s)', (SELECT max(id) FROM app.admin_mail_pauses()) + 1000)),
  'invite mail: not paused');

SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000a1');
SELECT pg_temp.expect('claims again', pg_temp.try($q$
  SELECT app.claim_invite_mail('bbbbbbbb-0000-4000-8000-0000000000a1', 1)$q$),
  'ok');
RESET ROLE;

-- After resuming, old reports don't count: one new complaint isn't enough.
SELECT pg_temp.as_person('', '');
SET LOCAL ROLE app_mail_reports;
SELECT pg_temp.expect('fresh start', pg_temp.report('c4', 'complaint',
  'dddddddd-0000-4000-8000-0000000000a1', NULL), 'recorded');
RESET ROLE;

SELECT pg_temp.expect('audit', (SELECT string_agg(action || ':' ||
  coalesce(actor_id::text, '-'), ',' ORDER BY id) FROM audit_log
  WHERE action LIKE 'mail.invites_%'
    AND (organization_id = 'dddddddd-0000-4000-8000-0000000000a1'
         OR target_id = 'aaaaaaaa-0000-4000-8000-0000000000a3')),
  'mail.invites_paused:-,mail.invites_paused:-,'
  'mail.invites_resumed:aaaaaaaa-0000-4000-8000-0000000000a2');

ROLLBACK;
