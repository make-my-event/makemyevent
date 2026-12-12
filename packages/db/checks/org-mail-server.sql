-- Custom mail (20261218130000_org_mail_server): only an organization's owner
-- and admins, with both sign-in steps, see or change its mail server; every
-- change is in the audit log without the login; anyone sending an event's
-- email gets the sealed login and nothing else. Rolled back.
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-0000000000e1', 'om-owner@test.local', 'Owner'),
  ('aaaaaaaa-0000-4000-8000-0000000000e2', 'om-admin@test.local', 'Admin'),
  ('aaaaaaaa-0000-4000-8000-0000000000e3', 'om-organizer@test.local', 'Organizer'),
  ('aaaaaaaa-0000-4000-8000-0000000000e4', 'om-other@test.local', 'Other');
INSERT INTO organizations (id, owner_user_id, handle, name) VALUES
  ('dddddddd-0000-4000-8000-0000000000e1', 'aaaaaaaa-0000-4000-8000-0000000000e1',
   'om-check-org', 'Mail check');
INSERT INTO organization_members (organization_id, email, display_name, role,
  user_id, joined_at) VALUES
  ('dddddddd-0000-4000-8000-0000000000e1', 'om-admin@test.local', 'Admin', 'admin',
   'aaaaaaaa-0000-4000-8000-0000000000e2', now()),
  ('dddddddd-0000-4000-8000-0000000000e1', 'om-organizer@test.local', 'Organizer',
   'organizer', 'aaaaaaaa-0000-4000-8000-0000000000e3', now());
INSERT INTO events (id, host_user_id, organization_id, slug, title) VALUES
  ('bbbbbbbb-0000-4000-8000-0000000000e1', 'aaaaaaaa-0000-4000-8000-0000000000e1',
   'dddddddd-0000-4000-8000-0000000000e1', 'om-check-org-event', 'Org event'),
  ('bbbbbbbb-0000-4000-8000-0000000000e2', 'aaaaaaaa-0000-4000-8000-0000000000e1',
   NULL, 'om-check-own-event', 'Own event');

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
DECLARE
  message text;
BEGIN
  EXECUTE statement;
  RETURN 'ok';
EXCEPTION
  WHEN insufficient_privilege THEN RETURN 'denied';
  WHEN check_violation THEN
    GET STACKED DIAGNOSTICS message = CONSTRAINT_NAME;
    RETURN message;
END
$$;

CREATE FUNCTION pg_temp.as_person(who text, aal text DEFAULT 'aal2') RETURNS void
  LANGUAGE sql AS $$
  SELECT set_config('app.user_id', who, true), set_config('app.aal', aal, true);
$$;

CREATE FUNCTION pg_temp.save(host text DEFAULT 'smtp.example.com', port int DEFAULT 587)
  RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.try(format(
    $q$INSERT INTO org_mail_servers (organization_id, host, port, username,
         from_address, sealed)
       VALUES ('dddddddd-0000-4000-8000-0000000000e1', %L, %s, 'club@example.com',
         'tickets@example.com', 'p1.sealed')$q$, host, port))
$$;

CREATE FUNCTION pg_temp.seen() RETURNS text
  LANGUAGE sql AS $$ SELECT count(*)::text FROM org_mail_servers
    WHERE organization_id = 'dddddddd-0000-4000-8000-0000000000e1' $$;

GRANT EXECUTE ON FUNCTION pg_temp.expect(text, text, text), pg_temp.try(text),
  pg_temp.as_person(text, text), pg_temp.save(text, int), pg_temp.seen()
  TO app_user, app_payments;

SET LOCAL ROLE app_user;

-- ---- Who may save it ------------------------------------------------------

SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000e3');
SELECT pg_temp.expect('an organizer may not', pg_temp.save(), 'denied');
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000e4');
SELECT pg_temp.expect('someone else may not', pg_temp.save(), 'denied');
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000e2', 'aal1');
SELECT pg_temp.expect('not with one step', pg_temp.save(), 'denied');

SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000e2');
SELECT pg_temp.expect('port 25 is refused', pg_temp.save(port => 25),
  'org_mail_servers_port');
SELECT pg_temp.expect('an address is refused', pg_temp.save('10.0.0.1'),
  'org_mail_servers_host');
SELECT pg_temp.expect('an admin may', pg_temp.save(), 'ok');
SELECT pg_temp.expect('who saved it is stamped',
  (SELECT updated_by::text FROM org_mail_servers
    WHERE organization_id = 'dddddddd-0000-4000-8000-0000000000e1'),
  'aaaaaaaa-0000-4000-8000-0000000000e2');

-- ---- Who sees it ----------------------------------------------------------

SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000e1');
SELECT pg_temp.expect('the owner sees it', pg_temp.seen(), '1');
SELECT pg_temp.expect('the owner may change it',
  pg_temp.try($$UPDATE org_mail_servers SET port = 465
    WHERE organization_id = 'dddddddd-0000-4000-8000-0000000000e1'$$), 'ok');
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000e3');
SELECT pg_temp.expect('an organizer does not see it', pg_temp.seen(), '0');
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000e1', 'aal1');
SELECT pg_temp.expect('nor the owner with one step', pg_temp.seen(), '0');

-- ---- What a sender gets ---------------------------------------------------

SELECT pg_temp.as_person('');
SELECT pg_temp.expect('a visitor gets the sealed login for an org event',
  (SELECT format('%s|%s|%s', org_name, from_address, sealed)
     FROM app.event_mail_server('bbbbbbbb-0000-4000-8000-0000000000e1')),
  'Mail check|tickets@example.com|p1.sealed');
SELECT pg_temp.expect('nothing for a personal event',
  (SELECT count(*)::text FROM app.event_mail_server('bbbbbbbb-0000-4000-8000-0000000000e2')),
  '0');
SELECT pg_temp.expect('a visitor does not read the table', pg_temp.seen(), '0');

RESET ROLE;
SET LOCAL ROLE app_payments;
SELECT pg_temp.expect('the waiting list gets it too',
  (SELECT from_address FROM app.event_mail_server('bbbbbbbb-0000-4000-8000-0000000000e1')),
  'tickets@example.com');
RESET ROLE;

-- ---- Turning it off -------------------------------------------------------

SET LOCAL ROLE app_user;
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000e3');
SELECT pg_temp.try($$DELETE FROM org_mail_servers
  WHERE organization_id = 'dddddddd-0000-4000-8000-0000000000e1'$$);
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000e2');
SELECT pg_temp.expect('an organizer deleted nothing', pg_temp.seen(), '1');
SELECT pg_temp.expect('an admin turns it off',
  pg_temp.try($$DELETE FROM org_mail_servers
    WHERE organization_id = 'dddddddd-0000-4000-8000-0000000000e1'$$), 'ok');
SELECT pg_temp.expect('and it is gone', pg_temp.seen(), '0');
RESET ROLE;

SELECT pg_temp.expect('each change is logged, never the login',
  (SELECT string_agg(action || ':' || (details ? 'sealed')::text, ',' ORDER BY id)
     FROM audit_log WHERE organization_id = 'dddddddd-0000-4000-8000-0000000000e1'
       AND action LIKE 'mail_server.%'),
  'mail_server.add:false,mail_server.change:false,mail_server.remove:false');

ROLLBACK;
