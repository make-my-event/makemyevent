-- Organizations: who may create one, and the handle rules. Rolled back.
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('cccccccc-0000-4000-8000-000000000001', 'owner@test.local', 'Owner'),
  ('cccccccc-0000-4000-8000-000000000002', 'other@test.local', 'Other');

CREATE FUNCTION pg_temp.expect(what text, got text, wanted text) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  IF got IS DISTINCT FROM wanted THEN
    RAISE EXCEPTION '%: got %, wanted %', what, got, wanted;
  END IF;
END
$$;

-- Runs a statement as app_user and says which constraint or rule refused
-- it, or 'ok'.
CREATE FUNCTION pg_temp.try(statement text) RETURNS text
  LANGUAGE plpgsql AS $$
DECLARE
  name text;
BEGIN
  EXECUTE statement;
  RETURN 'ok';
EXCEPTION
  WHEN check_violation OR unique_violation THEN
    GET STACKED DIAGNOSTICS name = CONSTRAINT_NAME;
    RETURN name;
  WHEN foreign_key_violation THEN
    GET STACKED DIAGNOSTICS name = CONSTRAINT_NAME;
    RETURN name;
  WHEN insufficient_privilege THEN
    RETURN 'denied';
  WHEN raise_exception THEN
    RETURN 'refused';
END
$$;

SELECT set_config('app.user_id', 'cccccccc-0000-4000-8000-000000000001', true),
       set_config('app.aal', 'aal1', true);
SET LOCAL ROLE app_user;

-- Creating their own.
SELECT pg_temp.expect('creates own',
  pg_temp.try($$INSERT INTO organizations (id, owner_user_id, handle, name, kind)
    VALUES ('dddddddd-0000-4000-8000-000000000001',
            'cccccccc-0000-4000-8000-000000000001', 'test-guild', 'Test Guild',
            'community')$$), 'ok');

-- Not for someone else.
SELECT pg_temp.expect('not for another',
  pg_temp.try($$INSERT INTO organizations (owner_user_id, handle, name)
    VALUES ('cccccccc-0000-4000-8000-000000000002', 'their-guild', 'Theirs')$$),
  'denied');

-- Handles: taken, reserved, wrong shape.
SELECT pg_temp.expect('taken',
  pg_temp.try($$INSERT INTO organizations (owner_user_id, handle, name)
    VALUES ('cccccccc-0000-4000-8000-000000000001', 'test-guild', 'Again')$$),
  'organizations_handle_key');
SELECT pg_temp.expect('reserved',
  pg_temp.try($$INSERT INTO organizations (owner_user_id, handle, name)
    VALUES ('cccccccc-0000-4000-8000-000000000001', 'dashboard', 'Dash')$$),
  'organizations_handle_not_reserved');
SELECT pg_temp.expect('uppercase',
  pg_temp.try($$INSERT INTO organizations (owner_user_id, handle, name)
    VALUES ('cccccccc-0000-4000-8000-000000000001', 'Test-Two', 'Two')$$),
  'organizations_handle_shape');
SELECT pg_temp.expect('kind',
  pg_temp.try($$INSERT INTO organizations (owner_user_id, handle, name, kind)
    VALUES ('cccccccc-0000-4000-8000-000000000001', 'test-kind', 'Kind', 'club')$$),
  'organizations_kind');
SELECT pg_temp.expect('logo outside its folder',
  pg_temp.try($$INSERT INTO organizations (owner_user_id, handle, name, logo_path)
    VALUES ('cccccccc-0000-4000-8000-000000000001', 'test-logo', 'Logo',
            'events/x/logo')$$),
  'organizations_logo_path');

-- A parent they own is fine.
SELECT pg_temp.expect('own parent',
  pg_temp.try($$INSERT INTO organizations (owner_user_id, handle, name, parent_id)
    VALUES ('cccccccc-0000-4000-8000-000000000001', 'test-chapter', 'Chapter',
            'dddddddd-0000-4000-8000-000000000001')$$), 'ok');

-- Someone else cannot file theirs under it.
SELECT set_config('app.user_id', 'cccccccc-0000-4000-8000-000000000002', true);
SELECT pg_temp.expect('foreign parent',
  pg_temp.try($$INSERT INTO organizations (owner_user_id, handle, name, parent_id)
    VALUES ('cccccccc-0000-4000-8000-000000000002', 'test-squat', 'Squat',
            'dddddddd-0000-4000-8000-000000000001')$$), 'denied');

-- Anyone reads them, signed in or not.
SELECT pg_temp.expect('another reads',
  (SELECT count(*)::text FROM organizations
     WHERE owner_user_id = 'cccccccc-0000-4000-8000-000000000001'), '2');
SELECT set_config('app.user_id', '', true);
SELECT pg_temp.expect('a visitor reads',
  (SELECT name FROM organizations WHERE handle = 'test-guild'), 'Test Guild');

-- Events: the owner creates one under the organization; no one else can.
SELECT set_config('app.user_id', 'cccccccc-0000-4000-8000-000000000001', true);
SELECT pg_temp.expect('owner hosts under it',
  pg_temp.try($$INSERT INTO events (host_user_id, organization_id, slug, title)
    VALUES ('cccccccc-0000-4000-8000-000000000001',
            'dddddddd-0000-4000-8000-000000000001', 'org-check-event', 'Org event')$$),
  'ok');
SELECT pg_temp.expect('hosted by the organization',
  (SELECT h.name FROM events e, app.public_hosts(e.id) h
    WHERE e.slug = 'org-check-event' AND h.role = 'host'), 'Test Guild');
SELECT pg_temp.expect('cannot move it',
  pg_temp.try($$UPDATE events SET organization_id = NULL
    WHERE slug = 'org-check-event'$$), 'denied');
SELECT set_config('app.user_id', 'cccccccc-0000-4000-8000-000000000002', true);
SELECT pg_temp.expect('not under another''s',
  pg_temp.try($$INSERT INTO events (host_user_id, organization_id, slug, title)
    VALUES ('cccccccc-0000-4000-8000-000000000002',
            'dddddddd-0000-4000-8000-000000000001', 'org-check-squat', 'Squat')$$),
  'denied');

-- Profile settings: the owner edits the profile, never the address or owner.
SELECT set_config('app.user_id', 'cccccccc-0000-4000-8000-000000000001', true);
SELECT pg_temp.expect('owner edits',
  pg_temp.try($$UPDATE organizations SET name = 'Test Guild Two',
    tagline = 'Makers' WHERE handle = 'test-guild'$$), 'ok');
SELECT pg_temp.expect('address fixed',
  pg_temp.try($$UPDATE organizations SET handle = 'test-guild-new'
    WHERE handle = 'test-guild'$$), 'denied');
SELECT pg_temp.expect('owner fixed',
  pg_temp.try($$UPDATE organizations
    SET owner_user_id = 'cccccccc-0000-4000-8000-000000000002'
    WHERE handle = 'test-guild'$$), 'denied');
-- test-chapter sits under test-guild, so test-guild cannot sit under it.
SELECT pg_temp.expect('no loop',
  pg_temp.try($$UPDATE organizations SET parent_id = (
    SELECT id FROM organizations WHERE handle = 'test-chapter')
    WHERE handle = 'test-guild'$$), 'organizations_parent_loop');
SELECT pg_temp.expect('owner adds a link',
  pg_temp.try($$INSERT INTO organization_links (organization_id, kind, url, position)
    VALUES ('dddddddd-0000-4000-8000-000000000001', 'instagram',
            'https://instagram.com/testguild', 0)$$), 'ok');
SELECT pg_temp.expect('link shape',
  pg_temp.try($$INSERT INTO organization_links (organization_id, kind, url, position)
    VALUES ('dddddddd-0000-4000-8000-000000000001', 'website',
            'http://plain.example', 1)$$), 'organization_links_url');
SELECT pg_temp.expect('twelve at most',
  pg_temp.try($$INSERT INTO organization_links (organization_id, kind, url, position)
    VALUES ('dddddddd-0000-4000-8000-000000000001', 'website',
            'https://example.com', 12)$$), 'organization_links_position');

-- Someone else changes nothing: their update and delete find no rows.
SELECT set_config('app.user_id', 'cccccccc-0000-4000-8000-000000000002', true);
SELECT pg_temp.expect('another edits nothing',
  pg_temp.try($$UPDATE organizations SET name = 'Hijacked'
    WHERE handle = 'test-guild'$$), 'ok');
SELECT pg_temp.expect('another adds no link',
  pg_temp.try($$INSERT INTO organization_links (organization_id, kind, url, position)
    VALUES ('dddddddd-0000-4000-8000-000000000001', 'website',
            'https://spam.example', 1)$$), 'denied');
DELETE FROM organization_links;
SELECT set_config('app.user_id', '', true);
SELECT pg_temp.expect('still theirs',
  (SELECT name FROM organizations WHERE handle = 'test-guild'), 'Test Guild Two');
SELECT pg_temp.expect('a visitor reads links',
  (SELECT count(*)::text FROM organization_links
     WHERE organization_id = 'dddddddd-0000-4000-8000-000000000001'), '1');

-- The database's clock, not the writer's.
RESET ROLE;
SELECT pg_temp.expect('stamped',
  (SELECT (created_at > now() - interval '1 minute')::text
     FROM organizations WHERE handle = 'test-guild'), 'true');
SET LOCAL ROLE app_user;

-- ---- Team -----------------------------------------------------------------
RESET ROLE;
INSERT INTO users (id, email, display_name) VALUES
  ('cccccccc-0000-4000-8000-000000000003', 'admin@test.local', 'Admin'),
  ('cccccccc-0000-4000-8000-000000000004', 'door@test.local', 'Door');
SET LOCAL ROLE app_user;

-- Inviting takes the second step, and the owner's own word.
SELECT set_config('app.user_id', 'cccccccc-0000-4000-8000-000000000001', true),
       set_config('app.aal', 'aal1', true);
SELECT pg_temp.expect('invite needs two-step',
  pg_temp.try($$INSERT INTO organization_members
    (organization_id, email, display_name, role, invited_by_id)
    VALUES ('dddddddd-0000-4000-8000-000000000001', 'admin@test.local',
            'Admin', 'admin', 'cccccccc-0000-4000-8000-000000000001')$$),
  'denied');
SELECT set_config('app.aal', 'aal2', true);
SELECT pg_temp.expect('owner invites an admin',
  pg_temp.try($$INSERT INTO organization_members
    (organization_id, email, display_name, role, invited_by_id)
    VALUES ('dddddddd-0000-4000-8000-000000000001', 'admin@test.local',
            'Admin', 'admin', 'cccccccc-0000-4000-8000-000000000001')$$),
  'ok');
SELECT pg_temp.expect('owner invites a volunteer',
  pg_temp.try($$INSERT INTO organization_members
    (organization_id, email, display_name, role, invited_by_id)
    VALUES ('dddddddd-0000-4000-8000-000000000001', 'door@test.local',
            'Door', 'volunteer', 'cccccccc-0000-4000-8000-000000000001')$$),
  'ok');
SELECT pg_temp.expect('no fifth role',
  pg_temp.try($$INSERT INTO organization_members
    (organization_id, email, display_name, role, invited_by_id)
    VALUES ('dddddddd-0000-4000-8000-000000000001', 'x@test.local',
            'X', 'owner', 'cccccccc-0000-4000-8000-000000000001')$$),
  'organization_members_role');
SELECT pg_temp.expect('no joining by hand',
  pg_temp.try($$INSERT INTO organization_members
    (organization_id, email, display_name, role, invited_by_id, user_id)
    VALUES ('dddddddd-0000-4000-8000-000000000001', 'y@test.local',
            'Y', 'admin', 'cccccccc-0000-4000-8000-000000000001',
            'cccccccc-0000-4000-8000-000000000002')$$),
  'denied');

-- With others in it, the owner needs the second step too.
SELECT set_config('app.aal', 'aal1', true);
SELECT pg_temp.expect('owner at one step',
  app.org_access('dddddddd-0000-4000-8000-000000000001'), NULL);

-- Invitations become memberships on sign-in.
SELECT set_config('app.user_id', 'cccccccc-0000-4000-8000-000000000003', true),
       set_config('app.aal', 'aal2', true);
SELECT pg_temp.expect('admin claims', app.claim_invites()::text, '1');
SELECT set_config('app.user_id', 'cccccccc-0000-4000-8000-000000000004', true),
       set_config('app.aal', 'aal1', true);
SELECT pg_temp.expect('volunteer claims', app.claim_invites()::text, '1');

-- A volunteer sees the team, changes none of it, and creates no events.
SELECT pg_temp.expect('volunteer sees the team',
  (SELECT count(*)::text FROM organization_members), '2');
SELECT pg_temp.expect('volunteer invites no one',
  pg_temp.try($$INSERT INTO organization_members
    (organization_id, email, display_name, role, invited_by_id)
    VALUES ('dddddddd-0000-4000-8000-000000000001', 'z@test.local',
            'Z', 'volunteer', 'cccccccc-0000-4000-8000-000000000004')$$),
  'denied');
SELECT pg_temp.expect('volunteer creates no event',
  pg_temp.try($$INSERT INTO events (host_user_id, organization_id, slug, title)
    VALUES ('cccccccc-0000-4000-8000-000000000004',
            'dddddddd-0000-4000-8000-000000000001', 'org-check-door', 'Door')$$),
  'denied');

-- An admin edits the profile and creates events; deletes nothing.
SELECT set_config('app.user_id', 'cccccccc-0000-4000-8000-000000000003', true),
       set_config('app.aal', 'aal2', true);
SELECT pg_temp.expect('admin edits',
  pg_temp.try($$UPDATE organizations SET tagline = 'By the admin'
    WHERE handle = 'test-guild'$$), 'ok');
SELECT pg_temp.expect('admin creates an event',
  pg_temp.try($$INSERT INTO events (host_user_id, organization_id, slug, title)
    VALUES ('cccccccc-0000-4000-8000-000000000003',
            'dddddddd-0000-4000-8000-000000000001', 'org-check-meetup',
            'Meetup')$$), 'ok');
DELETE FROM organizations WHERE handle = 'test-guild';
SELECT pg_temp.expect('admin deletes nothing',
  (SELECT tagline FROM organizations WHERE handle = 'test-guild'),
  'By the admin');

-- The organization's roles reach its events: the higher role wins.
SELECT set_config('app.user_id', 'cccccccc-0000-4000-8000-000000000004', true),
       set_config('app.aal', 'aal1', true);
SELECT pg_temp.expect('volunteer at the event',
  app.team_role((SELECT id FROM events WHERE slug = 'org-check-meetup')), 'volunteer');
SELECT pg_temp.expect('volunteer sees the draft',
  (SELECT count(*)::text FROM events
    WHERE slug = 'org-check-meetup'), '1');
SELECT set_config('app.user_id', 'cccccccc-0000-4000-8000-000000000001', true),
       set_config('app.aal', 'aal2', true);
SELECT pg_temp.expect('owner at the event',
  app.team_role((SELECT id FROM events WHERE slug = 'org-check-meetup')), 'owner');

-- An admin may change roles; the change is written down.
SELECT set_config('app.user_id', 'cccccccc-0000-4000-8000-000000000003', true);
SELECT pg_temp.expect('admin changes a role',
  pg_temp.try($$UPDATE organization_members SET role = 'organizer'
    WHERE email = 'door@test.local'$$), 'ok');
SELECT pg_temp.expect('audit: adds and the role change',
  (SELECT string_agg(action, ',' ORDER BY id) FROM audit_log
    WHERE organization_id = 'dddddddd-0000-4000-8000-000000000001'),
  'org_member.add,org_member.add,org_member.role');
SELECT pg_temp.expect('audit names who',
  (SELECT actor_id::text FROM audit_log
    WHERE action = 'org_member.role'), 'cccccccc-0000-4000-8000-000000000003');

-- Handing on: only to a joined admin, only by the owner.
SELECT pg_temp.expect('admin cannot hand on',
  pg_temp.try($$SELECT app.transfer_organization(
    'dddddddd-0000-4000-8000-000000000001',
    (SELECT id FROM organization_members WHERE email = 'admin@test.local'))$$),
  'refused');
SELECT set_config('app.user_id', 'cccccccc-0000-4000-8000-000000000001', true);
SELECT pg_temp.expect('not to an organizer',
  pg_temp.try($$SELECT app.transfer_organization(
    'dddddddd-0000-4000-8000-000000000001',
    (SELECT id FROM organization_members WHERE email = 'door@test.local'))$$),
  'refused');
SELECT pg_temp.expect('owner hands on',
  pg_temp.try($$SELECT app.transfer_organization(
    'dddddddd-0000-4000-8000-000000000001',
    (SELECT id FROM organization_members WHERE email = 'admin@test.local'))$$),
  'ok');
SELECT pg_temp.expect('old owner stays as admin',
  (SELECT role FROM organization_members WHERE email = 'owner@test.local'),
  'admin');
SELECT pg_temp.expect('new owner',
  app.org_role('dddddddd-0000-4000-8000-000000000001'), 'admin');

-- Leaving: anyone may take themself off.
SELECT set_config('app.user_id', 'cccccccc-0000-4000-8000-000000000004', true),
       set_config('app.aal', 'aal1', true);
SELECT pg_temp.expect('organizer leaves',
  pg_temp.try($$DELETE FROM organization_members
    WHERE user_id = 'cccccccc-0000-4000-8000-000000000004'$$), 'ok');
SELECT pg_temp.expect('gone',
  (SELECT count(*)::text FROM organization_members
    WHERE email = 'door@test.local'), '0');

-- Deleting: the new owner, never while it hosts events.
SELECT set_config('app.user_id', 'cccccccc-0000-4000-8000-000000000003', true),
       set_config('app.aal', 'aal2', true);
SELECT pg_temp.expect('not while it hosts events',
  pg_temp.try($$DELETE FROM organizations WHERE handle = 'test-guild'$$),
  'events_organization_id_fkey');
-- The owner may delete the organization's drafts, another host's too; each
-- delete is in the audit log.
SELECT pg_temp.expect('owner deletes the drafts',
  pg_temp.try($$DELETE FROM events
    WHERE organization_id = 'dddddddd-0000-4000-8000-000000000001'$$), 'ok');
RESET ROLE;
SELECT pg_temp.expect('drafts gone',
  (SELECT count(*)::text FROM events
    WHERE organization_id = 'dddddddd-0000-4000-8000-000000000001'), '0');
SET LOCAL ROLE app_user;
UPDATE organizations SET parent_id = NULL WHERE handle = 'test-chapter';
SELECT pg_temp.expect('owner deletes',
  pg_temp.try($$DELETE FROM organizations WHERE handle = 'test-guild'$$), 'ok');
RESET ROLE;
SELECT pg_temp.expect('deleted',
  (SELECT count(*)::text FROM organizations WHERE handle = 'test-guild'), '0');
SELECT pg_temp.expect('audit outlives it',
  (SELECT string_agg(action, ',' ORDER BY id) FROM audit_log
    WHERE organization_id = 'dddddddd-0000-4000-8000-000000000001'
      AND id > (SELECT max(id) FROM audit_log
                WHERE action = 'org_member.add'
                  AND details->>'email' = 'owner@test.local')),
  'organization.transfer,org_member.leave,event.delete,event.delete,organization.delete');
SET LOCAL ROLE app_user;

ROLLBACK;
