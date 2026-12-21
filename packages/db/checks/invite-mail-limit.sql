-- Invite email limit (20261219130000_invite_mail_limit): an organization's
-- events share 15 invite emails a week through MakeMyEvent's mail, all or
-- none per send, until a platform admin verifies it; a person's own event
-- counts under its host; an organization's own mail server has no limit.
-- Only platform admins verify, and both directions are in the audit log.
-- Rolled back.
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-0000000000f1', 'iml-owner@test.local', 'Owner'),
  ('aaaaaaaa-0000-4000-8000-0000000000f2', 'iml-other@test.local', 'Other'),
  ('aaaaaaaa-0000-4000-8000-0000000000f3', 'iml-staff@test.local', 'Staff');
INSERT INTO platform_admins (user_id) VALUES
  ('aaaaaaaa-0000-4000-8000-0000000000f3');
INSERT INTO organizations (id, owner_user_id, handle, name) VALUES
  ('dddddddd-0000-4000-8000-0000000000f1', 'aaaaaaaa-0000-4000-8000-0000000000f1',
   'iml-check-org', 'Limit check'),
  ('dddddddd-0000-4000-8000-0000000000f2', 'aaaaaaaa-0000-4000-8000-0000000000f1',
   'iml-check-own-mail', 'Own mail check');
INSERT INTO org_mail_servers (organization_id, host, port, username,
  from_address, sealed) VALUES
  ('dddddddd-0000-4000-8000-0000000000f2', 'smtp.example.com', 587, 'u',
   'hi@example.com', 'p1.sealed');
INSERT INTO events (id, host_user_id, organization_id, slug, title) VALUES
  ('bbbbbbbb-0000-4000-8000-0000000000f1', 'aaaaaaaa-0000-4000-8000-0000000000f1',
   'dddddddd-0000-4000-8000-0000000000f1', 'iml-check-a', 'Org event A'),
  ('bbbbbbbb-0000-4000-8000-0000000000f2', 'aaaaaaaa-0000-4000-8000-0000000000f1',
   'dddddddd-0000-4000-8000-0000000000f1', 'iml-check-b', 'Org event B'),
  ('bbbbbbbb-0000-4000-8000-0000000000f3', 'aaaaaaaa-0000-4000-8000-0000000000f1',
   NULL, 'iml-check-own', 'Own event'),
  ('bbbbbbbb-0000-4000-8000-0000000000f4', 'aaaaaaaa-0000-4000-8000-0000000000f1',
   'dddddddd-0000-4000-8000-0000000000f2', 'iml-check-smtp', 'Own mail event');

CREATE FUNCTION pg_temp.expect(what text, got text, wanted text) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  IF got IS DISTINCT FROM wanted THEN
    RAISE EXCEPTION '%: got %, wanted %', what, got, wanted;
  END IF;
END
$$;

-- Runs a statement and says what refused it, or 'ok'.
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

CREATE FUNCTION pg_temp.claim(event text, n int) RETURNS text
  LANGUAGE sql AS $$
  SELECT pg_temp.try(format('SELECT app.claim_invite_mail(%L::uuid, %s)',
                            event, n));
$$;

GRANT EXECUTE ON FUNCTION pg_temp.expect(text, text, text), pg_temp.try(text),
  pg_temp.as_person(text, text), pg_temp.claim(text, int) TO app_user;

SET LOCAL ROLE app_user;

-- The tables themselves are closed to everyone.
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000f1');
SELECT pg_temp.expect('read trust',
  pg_temp.try('SELECT * FROM org_mail_trust'), 'denied');
SELECT pg_temp.expect('read sends',
  pg_temp.try('SELECT * FROM invite_mail_sends'), 'denied');
SELECT pg_temp.expect('write sends', pg_temp.try($q$
  DELETE FROM invite_mail_sends$q$), 'denied');

-- Someone off the event can neither claim nor read.
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000f2');
SELECT pg_temp.expect('stranger claims',
  pg_temp.claim('bbbbbbbb-0000-4000-8000-0000000000f1', 1), 'denied');
SELECT pg_temp.expect('stranger reads', pg_temp.try($q$
  SELECT * FROM app.invite_mail_allowance(
    'bbbbbbbb-0000-4000-8000-0000000000f1')$q$), 'denied');

-- 15 a week, shared by the organization's events, all or none.
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000f1');
SELECT pg_temp.expect('first 10',
  pg_temp.claim('bbbbbbbb-0000-4000-8000-0000000000f1', 10), 'ok');
SELECT pg_temp.expect('6 more, other event',
  pg_temp.claim('bbbbbbbb-0000-4000-8000-0000000000f2', 6),
  'invite mail: over 5');
SELECT pg_temp.expect('5 more',
  pg_temp.claim('bbbbbbbb-0000-4000-8000-0000000000f2', 5), 'ok');
SELECT pg_temp.expect('used', (SELECT used::text FROM app.invite_mail_allowance(
  'bbbbbbbb-0000-4000-8000-0000000000f1')), '15');
SELECT pg_temp.expect('count bounds',
  pg_temp.claim('bbbbbbbb-0000-4000-8000-0000000000f1', 51),
  'invite mail: count');

-- Settling gives back what didn't go out, and only ever lowers.
RESET ROLE;
SELECT set_config('check.first', (SELECT min(id)::text FROM invite_mail_sends
  WHERE organization_id = 'dddddddd-0000-4000-8000-0000000000f1'), true);
SET LOCAL ROLE app_user;
SELECT app.settle_invite_mail(current_setting('check.first')::bigint, 8);
SELECT app.settle_invite_mail(current_setting('check.first')::bigint, 50);
SELECT pg_temp.expect('after settling', (SELECT used::text FROM
  app.invite_mail_allowance('bbbbbbbb-0000-4000-8000-0000000000f1')), '13');
SELECT pg_temp.expect('the 2 given back',
  pg_temp.claim('bbbbbbbb-0000-4000-8000-0000000000f1', 2), 'ok');

-- A person's own event has its own 15.
SELECT pg_temp.expect('own event',
  pg_temp.claim('bbbbbbbb-0000-4000-8000-0000000000f3', 15), 'ok');
SELECT pg_temp.expect('own event over',
  pg_temp.claim('bbbbbbbb-0000-4000-8000-0000000000f3', 1),
  'invite mail: over 0');

-- The organization's own mail server: no limit, nothing counted.
SELECT pg_temp.expect('own server', (SELECT coalesce(
  app.claim_invite_mail('bbbbbbbb-0000-4000-8000-0000000000f4', 50)::text,
  'none')), 'none');

-- Only a platform admin, with both steps, verifies.
SELECT pg_temp.expect('owner verifies', pg_temp.try($q$
  SELECT app.verify_org_mail('iml-check-org', 500, NULL)$q$), 'denied');
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000f3', 'aal1');
SELECT pg_temp.expect('admin, one step', pg_temp.try($q$
  SELECT app.verify_org_mail('iml-check-org', 500, NULL)$q$), 'denied');
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000f3');
SELECT pg_temp.expect('no such org', pg_temp.try($q$
  SELECT app.verify_org_mail('iml-nobody', 500, NULL)$q$),
  'invite mail: no such organization');
SELECT pg_temp.expect('admin verifies', pg_temp.try($q$
  SELECT app.verify_org_mail(' IML-check-org ', 500, 'Asked by email')$q$), 'ok');
SELECT pg_temp.expect('listed', (SELECT verified::text || '/' || used::text
  FROM app.admin_mail_orgs() WHERE handle = 'iml-check-org'), 'true/15');

SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000f1');
SELECT pg_temp.expect('verified: room for more',
  pg_temp.claim('bbbbbbbb-0000-4000-8000-0000000000f1', 50), 'ok');
SELECT pg_temp.expect('owner lists', pg_temp.try($q$
  SELECT * FROM app.admin_mail_orgs()$q$), 'denied');
SELECT pg_temp.expect('owner unverifies', pg_temp.try($q$
  SELECT app.unverify_org_mail('dddddddd-0000-4000-8000-0000000000f1')$q$),
  'denied');

SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000f3');
SELECT pg_temp.expect('admin unverifies', pg_temp.try($q$
  SELECT app.unverify_org_mail('dddddddd-0000-4000-8000-0000000000f1')$q$), 'ok');
SELECT pg_temp.expect('twice', pg_temp.try($q$
  SELECT app.unverify_org_mail('dddddddd-0000-4000-8000-0000000000f1')$q$),
  'invite mail: not verified');

SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000f1');
SELECT pg_temp.expect('back to 15',
  pg_temp.claim('bbbbbbbb-0000-4000-8000-0000000000f1', 1),
  'invite mail: over 0');

RESET ROLE;
SELECT pg_temp.expect('audit', (SELECT string_agg(action || ':' ||
  coalesce(actor_id::text, '-'), ',' ORDER BY id) FROM audit_log
  WHERE organization_id = 'dddddddd-0000-4000-8000-0000000000f1'),
  'org.mail_verify:aaaaaaaa-0000-4000-8000-0000000000f3,'
  'org.mail_unverify:aaaaaaaa-0000-4000-8000-0000000000f3');

ROLLBACK;
