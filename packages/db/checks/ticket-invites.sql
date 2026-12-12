-- Invite-only tickets (20261218100000_ticket_invites): a share link, an
-- access code and an email invitation each open their own ticket, as often
-- as they allow; one turned off, ended, for another ticket or another
-- person's email opens nothing. Rolled back.
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-0000000000b1', 'invite-host@test.local', 'Host');
INSERT INTO events (id, host_user_id, slug, title, currency, time_zone,
  starts_at, ends_at, venue_name, registration_opens_at) VALUES
  ('bbbbbbbb-0000-4000-8000-0000000000b1', 'aaaaaaaa-0000-4000-8000-0000000000b1',
   'ticket-invites', 'Invites', 'INR', 'Asia/Kolkata',
   now() + interval '7 days', now() + interval '7 days 3 hours', 'Hall',
   now() - interval '2 days');
INSERT INTO ticket_types (id, event_id, name, invite_only) VALUES
  ('cccccccc-0000-4000-8000-0000000000b1', 'bbbbbbbb-0000-4000-8000-0000000000b1',
   'Speakers', true),
  ('cccccccc-0000-4000-8000-0000000000b2', 'bbbbbbbb-0000-4000-8000-0000000000b1',
   'General', false);
-- A link for one booking, a code for two, an email invitation, a link
-- turned off and one that has ended.
INSERT INTO ticket_invites (id, ticket_type_id, event_id, kind, token_hash,
  code, email, max_uses, revoked_at, expires_at) VALUES
  ('dddddddd-0000-4000-8000-0000000000b1', 'cccccccc-0000-4000-8000-0000000000b1',
   'bbbbbbbb-0000-4000-8000-0000000000b1', 'link',
   sha256(convert_to('link-token-one', 'UTF8')), NULL, NULL, 1, NULL, NULL),
  ('dddddddd-0000-4000-8000-0000000000b2', 'cccccccc-0000-4000-8000-0000000000b1',
   'bbbbbbbb-0000-4000-8000-0000000000b1', 'code', NULL, 'SPEAK2026', NULL, 2,
   NULL, NULL),
  ('dddddddd-0000-4000-8000-0000000000b3', 'cccccccc-0000-4000-8000-0000000000b1',
   'bbbbbbbb-0000-4000-8000-0000000000b1', 'email',
   sha256(convert_to('email-token', 'UTF8')), NULL, 'asha@test.local', NULL,
   NULL, NULL),
  ('dddddddd-0000-4000-8000-0000000000b4', 'cccccccc-0000-4000-8000-0000000000b1',
   'bbbbbbbb-0000-4000-8000-0000000000b1', 'link',
   sha256(convert_to('link-token-off', 'UTF8')), NULL, NULL, NULL, now(), NULL),
  ('dddddddd-0000-4000-8000-0000000000b5', 'cccccccc-0000-4000-8000-0000000000b1',
   'bbbbbbbb-0000-4000-8000-0000000000b1', 'link',
   sha256(convert_to('link-token-ended', 'UTF8')), NULL, NULL, NULL, NULL,
   now() - interval '1 minute');
UPDATE events SET status = 'published' WHERE id = 'bbbbbbbb-0000-4000-8000-0000000000b1';
SET CONSTRAINTS ALL IMMEDIATE;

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

CREATE FUNCTION pg_temp.register(ticket text, email text, invite text) RETURNS text
  LANGUAGE sql AS $$
  SELECT pg_temp.try(format(
    'SELECT * FROM app.register_self(%L, %L, %L, %L, %L::jsonb, false, 1, NULL, %L)',
    'bbbbbbbb-0000-4000-8000-0000000000b1', ticket, 'Guest', email,
    (SELECT jsonb_agg(jsonb_build_object('field_id', f.id, 'value',
              CASE WHEN f.core = 'name' THEN to_jsonb('Guest'::text)
                   ELSE to_jsonb(email) END, 'other_text', NULL))
       FROM form_fields f
      WHERE f.event_id = 'bbbbbbbb-0000-4000-8000-0000000000b1'
        AND f.core IN ('name', 'email') AND f.archived_at IS NULL),
    invite))
$$;

-- Without an invite, an invite-only ticket is refused; the other isn't.
SELECT pg_temp.expect('no invite',
  pg_temp.register('cccccccc-0000-4000-8000-0000000000b1', 'a@test.local', NULL),
  'registration: invite only');
SELECT pg_temp.expect('public ticket',
  pg_temp.register('cccccccc-0000-4000-8000-0000000000b2', 'b@test.local', NULL),
  'ok');

-- The link: once, then used up; the page stops offering it too.
SELECT pg_temp.expect('link',
  pg_temp.register('cccccccc-0000-4000-8000-0000000000b1', 'c@test.local', 'link-token-one'),
  'ok');
SELECT pg_temp.expect('link kept on the place',
  (SELECT invite_id::text FROM registrations WHERE attendee_email = 'c@test.local'),
  'dddddddd-0000-4000-8000-0000000000b1');
SELECT pg_temp.expect('link used up',
  pg_temp.register('cccccccc-0000-4000-8000-0000000000b1', 'd@test.local', 'link-token-one'),
  'registration: invite used');
SELECT pg_temp.expect('used-up link on the page',
  (SELECT count(*)::text FROM app.invite_preview(
    'bbbbbbbb-0000-4000-8000-0000000000b1', 'link-token-one')),
  '0');
-- The one who used it, back again: told they're registered, not refused.
SELECT pg_temp.expect('link, same person again',
  pg_temp.register('cccccccc-0000-4000-8000-0000000000b1', 'c@test.local', 'link-token-one'),
  'ok');

-- A cancelled place gives its use back.
UPDATE registrations SET status = 'cancelled' WHERE attendee_email = 'c@test.local';
SELECT pg_temp.expect('use given back',
  pg_temp.register('cccccccc-0000-4000-8000-0000000000b1', 'd@test.local', 'link-token-one'),
  'ok');

-- The code, typed in any case, twice; not for another ticket.
SELECT pg_temp.expect('code',
  pg_temp.register('cccccccc-0000-4000-8000-0000000000b1', 'e@test.local', ' speak2026 '),
  'ok');
SELECT pg_temp.expect('code for another ticket',
  pg_temp.register('cccccccc-0000-4000-8000-0000000000b2', 'f@test.local', 'SPEAK2026'),
  'registration: invite invalid');
SELECT pg_temp.expect('code, second use',
  pg_temp.register('cccccccc-0000-4000-8000-0000000000b1', 'g@test.local', 'SPEAK2026'),
  'ok');
SELECT pg_temp.expect('code used up',
  pg_temp.register('cccccccc-0000-4000-8000-0000000000b1', 'h@test.local', 'SPEAK2026'),
  'registration: invite used');

-- The email invitation: only its own address.
SELECT pg_temp.expect('email invite, page shows its address',
  (SELECT email FROM app.invite_preview(
    'bbbbbbbb-0000-4000-8000-0000000000b1', 'email-token')),
  'asha@test.local');
SELECT pg_temp.expect('email invite, someone else',
  pg_temp.register('cccccccc-0000-4000-8000-0000000000b1', 'i@test.local', 'email-token'),
  'registration: invite email');
SELECT pg_temp.expect('email invite, its person',
  pg_temp.register('cccccccc-0000-4000-8000-0000000000b1', 'Asha@test.local', 'email-token'),
  'ok');

-- Turned off, ended, or made up: nothing.
SELECT pg_temp.expect('turned off',
  pg_temp.register('cccccccc-0000-4000-8000-0000000000b1', 'j@test.local', 'link-token-off'),
  'registration: invite invalid');
SELECT pg_temp.expect('ended',
  pg_temp.register('cccccccc-0000-4000-8000-0000000000b1', 'k@test.local', 'link-token-ended'),
  'registration: invite invalid');
SELECT pg_temp.expect('made up',
  pg_temp.register('cccccccc-0000-4000-8000-0000000000b1', 'l@test.local', 'guessing'),
  'registration: invite invalid');

-- A guest's connection can ask the page's question, not count or find invites.
SET LOCAL ROLE app_user;
SELECT pg_temp.expect('preview as a visitor',
  (SELECT ticket_id::text FROM app.invite_preview(
    'bbbbbbbb-0000-4000-8000-0000000000b1', 'SPEAK2026')),
  NULL);
SELECT pg_temp.expect('find_invite closed to guests',
  pg_temp.try($q$SELECT app.find_invite('bbbbbbbb-0000-4000-8000-0000000000b1', 'SPEAK2026')$q$),
  'permission denied for function find_invite');
RESET ROLE;

ROLLBACK;
