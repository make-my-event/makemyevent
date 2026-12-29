-- Duplicating an event (20261204150000_duplicate_event): only its owner, at
-- the second step when it has a team; the copy is a draft with no dates or
-- guests; its form, pass designs and doors point at its own rows, never
-- the original's; its team are invited afresh; its images are named under
-- its own folder. Rolled back.
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-000000000051', 'dup-host@test.local', 'Host'),
  ('aaaaaaaa-0000-4000-8000-000000000052', 'dup-admin@test.local', 'Admin'),
  ('aaaaaaaa-0000-4000-8000-000000000053', 'dup-door@test.local', 'Door');
INSERT INTO events (id, host_user_id, slug, title, time_zone, starts_at, ends_at,
  venue_name, poster_path, about, listed)
VALUES ('bbbbbbbb-0000-4000-8000-000000000051', 'aaaaaaaa-0000-4000-8000-000000000051',
  'dup-source', 'Source', 'Asia/Kolkata', now() + interval '1 day',
  now() + interval '2 days', 'Hall',
  'events/bbbbbbbb-0000-4000-8000-000000000051/poster-x',
  '{"type":"doc","content":[{"type":"image","attrs":{"src":"https://x/event-media/events/bbbbbbbb-0000-4000-8000-000000000051/about-y.webp","alt":""}}]}',
  true);
INSERT INTO ticket_types (id, event_id, name, position) VALUES
  ('cccccccc-0000-4000-8000-000000000051', 'bbbbbbbb-0000-4000-8000-000000000051', 'Day', 0),
  ('cccccccc-0000-4000-8000-000000000052', 'bbbbbbbb-0000-4000-8000-000000000051', 'VIP', 1);
UPDATE form_fields SET label = 'Your name'
 WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000051' AND core = 'name';
-- A question for VIPs only, one shown after it, and one archived.
INSERT INTO form_fields (id, event_id, kind, label, position, show_if) VALUES
  ('eeeeeeee-0000-4000-8000-000000000051', 'bbbbbbbb-0000-4000-8000-000000000051',
   'short_text', 'Seat', 13,
   '{"match":"all","conditions":[{"source":"ticket","op":"is","value":["cccccccc-0000-4000-8000-000000000052"]}]}'),
  ('eeeeeeee-0000-4000-8000-000000000052', 'bbbbbbbb-0000-4000-8000-000000000051',
   'short_text', 'Row', 14,
   '{"match":"all","conditions":[{"source":"eeeeeeee-0000-4000-8000-000000000051","op":"filled"}]}');
INSERT INTO form_fields (event_id, kind, label, position, archived_at) VALUES
  ('bbbbbbbb-0000-4000-8000-000000000051', 'short_text', 'Old', NULL, now());
INSERT INTO ticket_designs (ticket_type_id, event_id, base, layers) VALUES
  ('cccccccc-0000-4000-8000-000000000052', 'bbbbbbbb-0000-4000-8000-000000000051', 'classic',
   '[{"kind":"qr","x":24,"y":24,"size":120},
     {"kind":"text","x":200,"y":40,"width":200,"source":{"type":"question","fieldId":"eeeeeeee-0000-4000-8000-000000000051"}}]');
INSERT INTO event_doors (id, event_id, name, position) VALUES
  ('ffffffff-0000-4000-8000-000000000051', 'bbbbbbbb-0000-4000-8000-000000000051', 'North', 0),
  ('ffffffff-0000-4000-8000-000000000052', 'bbbbbbbb-0000-4000-8000-000000000051', 'South', 1);
UPDATE events SET doors_enabled = true WHERE id = 'bbbbbbbb-0000-4000-8000-000000000051';
INSERT INTO event_members (id, event_id, email, display_name, role, user_id, joined_at) VALUES
  ('99999999-0000-4000-8000-000000000051', 'bbbbbbbb-0000-4000-8000-000000000051',
   'dup-admin@test.local', 'Admin', 'admin', 'aaaaaaaa-0000-4000-8000-000000000052', now()),
  ('99999999-0000-4000-8000-000000000052', 'bbbbbbbb-0000-4000-8000-000000000051',
   'dup-door@test.local', 'Door', 'volunteer', 'aaaaaaaa-0000-4000-8000-000000000053', now());
INSERT INTO door_assignments (member_id, event_id, door_id) VALUES
  ('99999999-0000-4000-8000-000000000052', 'bbbbbbbb-0000-4000-8000-000000000051',
   'ffffffff-0000-4000-8000-000000000052');
-- A guest, who must not come along.
INSERT INTO registrations (event_id, ticket_type_id, attendee_name, attendee_email, source)
VALUES ('bbbbbbbb-0000-4000-8000-000000000051', 'cccccccc-0000-4000-8000-000000000051',
  'Guest', 'guest@test.local', 'invite');

CREATE FUNCTION pg_temp.try(statement text) RETURNS text
  LANGUAGE plpgsql AS $$
DECLARE
  message text;
BEGIN
  EXECUTE statement;
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS message = MESSAGE_TEXT;
  RETURN message;
END
$$;

CREATE FUNCTION pg_temp.expect(what text, got text, wanted text) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  IF got IS DISTINCT FROM wanted THEN
    RAISE EXCEPTION '%: got %, wanted %', what, got, wanted;
  END IF;
END
$$;

CREATE FUNCTION pg_temp.dup(slug text) RETURNS text
  LANGUAGE sql AS $$
  SELECT pg_temp.try(format(
    'SELECT app.duplicate_event(%L, %L, %L)',
    'bbbbbbbb-0000-4000-8000-000000000051', slug, 'Copy of Source'))
$$;

GRANT EXECUTE ON FUNCTION pg_temp.try(text), pg_temp.expect(text, text, text),
  pg_temp.dup(text) TO app_user;

SET LOCAL ROLE app_user;

-- The admin can't; nor the owner without the second step, with a team.
SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-000000000052', true),
       set_config('app.aal', 'aal2', true);
SELECT pg_temp.expect('admin duplicates', pg_temp.dup('dup-copy'), 'duplicate: not yours');
SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-000000000051', true),
       set_config('app.aal', 'aal1', true);
SELECT pg_temp.expect('owner at the first step', pg_temp.dup('dup-copy'), 'duplicate: two-step');

SELECT set_config('app.aal', 'aal2', true);
-- A taken address gives null, so the caller tries the next.
SELECT pg_temp.expect('taken address',
  (SELECT coalesce(app.duplicate_event('bbbbbbbb-0000-4000-8000-000000000051',
     'dup-source', 'Copy of Source')::text, 'null')), 'null');
SELECT pg_temp.expect('owner duplicates', pg_temp.dup('dup-copy'), 'ok');

RESET ROLE;

CREATE TEMP TABLE copy AS SELECT * FROM events WHERE slug = 'dup-copy';

SELECT pg_temp.expect('draft, no dates, owner',
  (SELECT format('%s %s %s %s %s', status, title, starts_at IS NULL,
     host_user_id, listed) FROM copy),
  'draft Copy of Source t aaaaaaaa-0000-4000-8000-000000000051 t');
SELECT pg_temp.expect('poster in its own folder',
  (SELECT poster_path FROM copy), 'events/' || (SELECT id FROM copy) || '/poster-x');
SELECT pg_temp.expect('about image in its own folder',
  (SELECT about #>> '{content,0,attrs,src}' FROM copy),
  'https://x/event-media/events/' || (SELECT id FROM copy) || '/about-y.webp');
SELECT pg_temp.expect('no guests',
  (SELECT count(*)::text FROM registrations WHERE event_id = (SELECT id FROM copy)), '0');
SELECT pg_temp.expect('tickets',
  (SELECT string_agg(name, ',' ORDER BY position) FROM ticket_types
    WHERE event_id = (SELECT id FROM copy)), 'Day,VIP');
SELECT pg_temp.expect('form',
  (SELECT string_agg(label, ',' ORDER BY position) FROM form_fields
    WHERE event_id = (SELECT id FROM copy)),
  (SELECT string_agg(label, ',' ORDER BY position) FROM form_fields
    WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000051' AND archived_at IS NULL));
SELECT pg_temp.expect('show-if follows the copy''s ticket',
  (SELECT f.show_if #>> '{conditions,0,value,0}' FROM form_fields f
    WHERE f.event_id = (SELECT id FROM copy) AND f.label = 'Seat'),
  (SELECT id::text FROM ticket_types WHERE event_id = (SELECT id FROM copy) AND name = 'VIP'));
SELECT pg_temp.expect('show-if follows the copy''s question',
  (SELECT f.show_if #>> '{conditions,0,source}' FROM form_fields f
    WHERE f.event_id = (SELECT id FROM copy) AND f.label = 'Row'),
  (SELECT id::text FROM form_fields WHERE event_id = (SELECT id FROM copy) AND label = 'Seat'));
SELECT pg_temp.expect('pass design follows the copy',
  (SELECT d.layers #>> '{1,source,fieldId}' FROM ticket_designs d
    JOIN ticket_types t ON t.id = d.ticket_type_id
    WHERE d.event_id = (SELECT id FROM copy) AND t.name = 'VIP'),
  (SELECT id::text FROM form_fields WHERE event_id = (SELECT id FROM copy) AND label = 'Seat'));
SELECT pg_temp.expect('team invited afresh',
  (SELECT string_agg(format('%s:%s:%s', email, role, user_id IS NULL), ',' ORDER BY email)
     FROM event_members WHERE event_id = (SELECT id FROM copy)),
  'dup-admin@test.local:admin:t,dup-door@test.local:volunteer:t');
SELECT pg_temp.expect('doors on, volunteer at the copy''s South',
  (SELECT format('%s %s', e.doors_enabled, d.name) FROM copy e
     JOIN door_assignments a ON a.event_id = e.id
     JOIN event_doors d ON d.id = a.door_id),
  't South');
-- And it can still be deleted, as a draft can.
DELETE FROM events WHERE id = (SELECT id FROM copy);

-- An organization's event (20270109090000_duplicate_org_access): its host
-- copies it only while still an owner, admin or organizer there. Removed,
-- or made a volunteer, they can't, though they still host the original.
INSERT INTO organizations (id, owner_user_id, handle, name) VALUES
  ('dddddddd-0000-4000-8000-000000000051', 'aaaaaaaa-0000-4000-8000-000000000052',
   'dup-guild', 'Dup Guild');
INSERT INTO organization_members (organization_id, email, display_name, role, user_id, joined_at)
VALUES ('dddddddd-0000-4000-8000-000000000051', 'dup-door@test.local', 'Door',
  'organizer', 'aaaaaaaa-0000-4000-8000-000000000053', now());
INSERT INTO events (id, host_user_id, organization_id, slug, title, time_zone)
VALUES ('bbbbbbbb-0000-4000-8000-000000000052', 'aaaaaaaa-0000-4000-8000-000000000053',
  'dddddddd-0000-4000-8000-000000000051', 'dup-org-source', 'Org source', 'Asia/Kolkata');

CREATE FUNCTION pg_temp.dup_org(slug text) RETURNS text
  LANGUAGE sql AS $$
  SELECT pg_temp.try(format(
    'SELECT app.duplicate_event(%L, %L, %L)',
    'bbbbbbbb-0000-4000-8000-000000000052', slug, 'Copy of Org source'))
$$;
GRANT EXECUTE ON FUNCTION pg_temp.dup_org(text) TO app_user;

SET LOCAL ROLE app_user;
SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-000000000053', true),
       set_config('app.aal', 'aal2', true);
SELECT pg_temp.expect('organizer copies the organization''s event',
  pg_temp.dup_org('dup-org-copy'), 'ok');
RESET ROLE;
SELECT pg_temp.expect('the copy is the organization''s',
  (SELECT organization_id::text FROM events WHERE slug = 'dup-org-copy'),
  'dddddddd-0000-4000-8000-000000000051');

UPDATE organization_members SET role = 'volunteer'
 WHERE organization_id = 'dddddddd-0000-4000-8000-000000000051';
SET LOCAL ROLE app_user;
SELECT pg_temp.expect('volunteer copies', pg_temp.dup_org('dup-org-copy-2'),
  'duplicate: organization');
RESET ROLE;

DELETE FROM organization_members
 WHERE organization_id = 'dddddddd-0000-4000-8000-000000000051';
SET LOCAL ROLE app_user;
SELECT pg_temp.expect('removed member copies', pg_temp.dup_org('dup-org-copy-3'),
  'duplicate: organization');
RESET ROLE;
SELECT pg_temp.expect('no copy made after removal',
  (SELECT count(*)::text FROM events WHERE slug IN ('dup-org-copy-2', 'dup-org-copy-3')), '0');

ROLLBACK;
