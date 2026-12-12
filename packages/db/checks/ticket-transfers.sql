-- A guest passing their place to someone else (20261218140000_ticket_transfers):
-- only on a ticket with Transfers on, a confirmed place, before the event
-- starts and check-in; one waiting at a time; never to themselves or to
-- someone already at the event. Accepting cancels the old place and makes a
-- new one, in one go, even on a full ticket; withdrawn or lapsed ones can't
-- be accepted. Visitors can't read the table. Audited. Rolled back.
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-0000000000e1', 'transfer-host@test.local', 'Host');
INSERT INTO events (id, host_user_id, slug, title, currency, time_zone,
  starts_at, ends_at, venue_name, registration_opens_at) VALUES
  ('bbbbbbbb-0000-4000-8000-0000000000e1', 'aaaaaaaa-0000-4000-8000-0000000000e1',
   'ticket-transfers', 'Transfers', 'INR', 'Asia/Kolkata',
   now() + interval '7 days', now() + interval '7 days 3 hours', 'Hall',
   now() - interval '2 days');
-- On: full at two places. Off: the other.
INSERT INTO ticket_types (id, event_id, name, price_minor, transferable, capacity) VALUES
  ('cccccccc-0000-4000-8000-0000000000e1', 'bbbbbbbb-0000-4000-8000-0000000000e1', 'On', 0, true, 2),
  ('cccccccc-0000-4000-8000-0000000000e2', 'bbbbbbbb-0000-4000-8000-0000000000e1', 'Off', 0, false, NULL);
UPDATE events SET status = 'published' WHERE id = 'bbbbbbbb-0000-4000-8000-0000000000e1';
INSERT INTO registrations (id, event_id, ticket_type_id, attendee_name, attendee_email, status, source, team_name, booking_id, booking_seat) VALUES
  ('dddddddd-0000-4000-8000-0000000000e1', 'bbbbbbbb-0000-4000-8000-0000000000e1', 'cccccccc-0000-4000-8000-0000000000e1', 'Holder', 'holder@test.local', 'confirmed', 'self', 'Rockets', 'eeeeeeee-0000-4000-8000-0000000000e1', 2),
  ('dddddddd-0000-4000-8000-0000000000e2', 'bbbbbbbb-0000-4000-8000-0000000000e1', 'cccccccc-0000-4000-8000-0000000000e1', 'In', 'in@test.local', 'confirmed', 'self', NULL, NULL, NULL),
  ('dddddddd-0000-4000-8000-0000000000e3', 'bbbbbbbb-0000-4000-8000-0000000000e1', 'cccccccc-0000-4000-8000-0000000000e2', 'Off', 'off@test.local', 'confirmed', 'self', NULL, NULL, NULL),
  ('dddddddd-0000-4000-8000-0000000000e4', 'bbbbbbbb-0000-4000-8000-0000000000e1', 'cccccccc-0000-4000-8000-0000000000e2', 'Waiting', 'wait@test.local', 'waitlisted', 'self', NULL, NULL, NULL);
INSERT INTO check_ins (registration_id, event_id)
VALUES ('dddddddd-0000-4000-8000-0000000000e2', 'bbbbbbbb-0000-4000-8000-0000000000e1');
INSERT INTO blocked_contacts (event_id, kind, value)
VALUES ('bbbbbbbb-0000-4000-8000-0000000000e1', 'email', 'blocked@test.local');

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

-- A token's hash, from a word.
CREATE FUNCTION pg_temp.h(word text) RETURNS bytea
  LANGUAGE sql AS $$ SELECT sha256(convert_to(word, 'UTF8')) $$;

CREATE FUNCTION pg_temp.start(id text, email text, word text) RETURNS text
  LANGUAGE sql AS $$
  SELECT pg_temp.try(format('SELECT * FROM app.start_transfer(%L, %L, %L, %L, %L::bytea)',
    id, 'bbbbbbbb-0000-4000-8000-0000000000e1', 'New Person', email, pg_temp.h(word)))
$$;

CREATE FUNCTION pg_temp.accept(word text, answers text) RETURNS text
  LANGUAGE sql AS $$
  SELECT pg_temp.try(format('SELECT * FROM app.accept_transfer(%L::bytea, %L, %L::jsonb)',
    pg_temp.h(word), 'New Person', answers))
$$;

CREATE FUNCTION pg_temp.allowed(id text) RETURNS text
  LANGUAGE sql AS $$
  SELECT allowed::text FROM app.transfer_state(id::uuid, 'bbbbbbbb-0000-4000-8000-0000000000e1')
$$;

CREATE FUNCTION pg_temp.state(word text) RETURNS text
  LANGUAGE sql AS $$
  SELECT state FROM app.transfer_view(pg_temp.h(word))
$$;

-- As a visitor, as the ticket page and the accept page call them.
SET LOCAL ROLE app_user;

SELECT pg_temp.expect('table closed', pg_temp.try('SELECT 1 FROM ticket_transfers'),
  'permission denied for table ticket_transfers');

SELECT pg_temp.expect('allowed: on', pg_temp.allowed('dddddddd-0000-4000-8000-0000000000e1'), 'true');
SELECT pg_temp.expect('allowed: checked in', pg_temp.allowed('dddddddd-0000-4000-8000-0000000000e2'), 'false');
SELECT pg_temp.expect('allowed: off', pg_temp.allowed('dddddddd-0000-4000-8000-0000000000e3'), 'false');
SELECT pg_temp.expect('allowed: waiting', pg_temp.allowed('dddddddd-0000-4000-8000-0000000000e4'), 'false');

SELECT pg_temp.expect('checked in', pg_temp.start('dddddddd-0000-4000-8000-0000000000e2', 'x@test.local', 'a'), 'transfer: checked in');
SELECT pg_temp.expect('off', pg_temp.start('dddddddd-0000-4000-8000-0000000000e3', 'x@test.local', 'a'), 'transfer: off');
SELECT pg_temp.expect('waiting', pg_temp.start('dddddddd-0000-4000-8000-0000000000e4', 'x@test.local', 'a'), 'transfer: gone');
SELECT pg_temp.expect('wrong event', pg_temp.try(format('SELECT * FROM app.start_transfer(%L, %L, %L, %L, %L::bytea)',
  'dddddddd-0000-4000-8000-0000000000e1', 'bbbbbbbb-0000-4000-8000-000000000000', 'N', 'x@test.local', pg_temp.h('a'))),
  'transfer: gone');
SELECT pg_temp.expect('to themselves', pg_temp.start('dddddddd-0000-4000-8000-0000000000e1', 'Holder@test.local', 'a'), 'transfer: self');
SELECT pg_temp.expect('already there', pg_temp.start('dddddddd-0000-4000-8000-0000000000e1', 'wait@test.local', 'a'), 'transfer: registered');
SELECT pg_temp.expect('blocked', pg_temp.start('dddddddd-0000-4000-8000-0000000000e1', 'blocked@test.local', 'a'), 'blocked contact');
SELECT pg_temp.expect('bad email', pg_temp.start('dddddddd-0000-4000-8000-0000000000e1', 'not an email', 'a'), 'transfer: bad input');

-- Started, then taken back: it can't be accepted.
SELECT pg_temp.expect('start', pg_temp.start('dddddddd-0000-4000-8000-0000000000e1', 'first@test.local', 'a'), 'ok');
SELECT pg_temp.expect('one at a time', pg_temp.start('dddddddd-0000-4000-8000-0000000000e1', 'second@test.local', 'b'), 'transfer: pending');
SELECT pg_temp.expect('pending shown',
  (SELECT pending_email FROM app.transfer_state('dddddddd-0000-4000-8000-0000000000e1', 'bbbbbbbb-0000-4000-8000-0000000000e1')),
  'first@test.local');
SELECT pg_temp.expect('view', pg_temp.state('a'), 'pending');
SELECT pg_temp.expect('withdraw',
  app.withdraw_transfer('dddddddd-0000-4000-8000-0000000000e1', 'bbbbbbbb-0000-4000-8000-0000000000e1')::text, 'true');
SELECT pg_temp.expect('withdraw twice',
  app.withdraw_transfer('dddddddd-0000-4000-8000-0000000000e1', 'bbbbbbbb-0000-4000-8000-0000000000e1')::text, 'false');
SELECT pg_temp.expect('view withdrawn', pg_temp.state('a'), 'withdrawn');
SELECT pg_temp.expect('accept withdrawn', pg_temp.accept('a', '[]'), 'transfer: withdrawn');
SELECT pg_temp.expect('unknown token', pg_temp.accept('nothing', '[]'), 'transfer: gone');

-- Again, and accepted: on a full ticket.
SELECT pg_temp.expect('start again', pg_temp.start('dddddddd-0000-4000-8000-0000000000e1', 'NEW@test.local', 'c'), 'ok');
SELECT pg_temp.expect('answers checked',
  pg_temp.accept('c', '[{"field_id":"ffffffff-0000-4000-8000-000000000000","value":"x"}]'),
  'registration: bad input');
SELECT pg_temp.expect('accept', pg_temp.accept('c', '[]'), 'ok');
SELECT pg_temp.expect('accept twice', pg_temp.accept('c', '[]'), 'transfer: accepted');
SELECT pg_temp.expect('view accepted', pg_temp.state('c'), 'accepted');
SELECT pg_temp.expect('old place', pg_temp.allowed('dddddddd-0000-4000-8000-0000000000e1'), 'false');
SELECT pg_temp.expect('given to',
  (SELECT given_to FROM app.transfer_state('dddddddd-0000-4000-8000-0000000000e1', 'bbbbbbbb-0000-4000-8000-0000000000e1')),
  'New Person');

RESET ROLE;
SELECT pg_temp.expect('old cancelled',
  (SELECT status FROM registrations WHERE id = 'dddddddd-0000-4000-8000-0000000000e1'), 'cancelled');
SELECT pg_temp.expect('new place',
  (SELECT status || ',' || attendee_email || ',' || attendee_name || ',' || team_name || ',' || booking_seat
     FROM registrations WHERE transferred_from_id = 'dddddddd-0000-4000-8000-0000000000e1'),
  'confirmed,new@test.local,New Person,Rockets,2');
SELECT pg_temp.expect('new code',
  (SELECT (n.ticket_code <> o.ticket_code)::text FROM registrations n
     JOIN registrations o ON o.id = n.transferred_from_id
    WHERE o.id = 'dddddddd-0000-4000-8000-0000000000e1'), 'true');
SELECT pg_temp.expect('count kept',
  (SELECT registered_count::text FROM ticket_types WHERE id = 'cccccccc-0000-4000-8000-0000000000e1'), '2');
SELECT pg_temp.expect('audited',
  (SELECT string_agg(action, ',' ORDER BY id) FROM audit_log
    WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000e1' AND action LIKE 'guest.transfer%'),
  'guest.transfer_start,guest.transfer_withdraw,guest.transfer_start,guest.transfer');
SELECT pg_temp.expect('no email in audit',
  (SELECT count(*)::text FROM audit_log
    WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000e1' AND details::text LIKE '%@%'), '0');

-- The new holder passes it on; then the event starts: it lapses.
SET LOCAL ROLE app_user;
SELECT pg_temp.expect('pass on',
  pg_temp.try(format('SELECT * FROM app.start_transfer(%L, %L, %L, %L, %L::bytea)',
    (SELECT to_registration_id FROM app.transfer_view(pg_temp.h('c'))),
    'bbbbbbbb-0000-4000-8000-0000000000e1', 'Third', 'third@test.local', pg_temp.h('d'))),
  'ok');
RESET ROLE;
UPDATE events SET starts_at = now() - interval '1 minute' WHERE id = 'bbbbbbbb-0000-4000-8000-0000000000e1';
SET LOCAL ROLE app_user;
SELECT pg_temp.expect('view lapsed', pg_temp.state('d'), 'lapsed');
SELECT pg_temp.expect('accept lapsed', pg_temp.accept('d', '[]'), 'transfer: lapsed');

ROLLBACK;
