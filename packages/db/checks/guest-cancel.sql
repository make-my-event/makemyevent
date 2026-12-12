-- A guest cancelling their own place (20261218120000_guest_cancel): a free
-- place or a waiting-list place, before the event starts, not checked in;
-- never a paid place or one member of a team. Recorded in the audit log.
-- Rolled back.
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-0000000000d1', 'cancel-host@test.local', 'Host');
INSERT INTO events (id, host_user_id, slug, title, currency, time_zone,
  starts_at, ends_at, venue_name, registration_opens_at) VALUES
  ('bbbbbbbb-0000-4000-8000-0000000000d1', 'aaaaaaaa-0000-4000-8000-0000000000d1',
   'guest-cancel', 'Cancel', 'INR', 'Asia/Kolkata',
   now() + interval '7 days', now() + interval '7 days 3 hours', 'Hall',
   now() - interval '2 days');
INSERT INTO ticket_types (id, event_id, name, price_minor, waitlist_enabled) VALUES
  ('cccccccc-0000-4000-8000-0000000000d1', 'bbbbbbbb-0000-4000-8000-0000000000d1', 'Free', 0, true),
  ('cccccccc-0000-4000-8000-0000000000d2', 'bbbbbbbb-0000-4000-8000-0000000000d1', 'Paid', 50000, true);
UPDATE events SET status = 'published' WHERE id = 'bbbbbbbb-0000-4000-8000-0000000000d1';
INSERT INTO registrations (id, event_id, ticket_type_id, attendee_name, attendee_email, status, source, team_name, booking_id, booking_seat, paid_how, paid_amount_minor) VALUES
  ('dddddddd-0000-4000-8000-0000000000d1', 'bbbbbbbb-0000-4000-8000-0000000000d1', 'cccccccc-0000-4000-8000-0000000000d1', 'Free', 'free@test.local', 'confirmed', 'self', NULL, NULL, NULL, NULL, NULL),
  ('dddddddd-0000-4000-8000-0000000000d2', 'bbbbbbbb-0000-4000-8000-0000000000d1', 'cccccccc-0000-4000-8000-0000000000d1', 'In', 'in@test.local', 'confirmed', 'self', NULL, NULL, NULL, NULL, NULL),
  ('dddddddd-0000-4000-8000-0000000000d3', 'bbbbbbbb-0000-4000-8000-0000000000d1', 'cccccccc-0000-4000-8000-0000000000d1', 'Team', 'team@test.local', 'confirmed', 'self', 'Rockets', 'eeeeeeee-0000-4000-8000-0000000000d1', 1, NULL, NULL),
  ('dddddddd-0000-4000-8000-0000000000d4', 'bbbbbbbb-0000-4000-8000-0000000000d1', 'cccccccc-0000-4000-8000-0000000000d2', 'Paid', 'paid@test.local', 'confirmed', 'invite', NULL, NULL, NULL, 'cash', 50000),
  ('dddddddd-0000-4000-8000-0000000000d6', 'bbbbbbbb-0000-4000-8000-0000000000d1', 'cccccccc-0000-4000-8000-0000000000d2', 'Comp', 'comp@test.local', 'confirmed', 'invite', NULL, NULL, NULL, 'complimentary', NULL),
  ('dddddddd-0000-4000-8000-0000000000d5', 'bbbbbbbb-0000-4000-8000-0000000000d1', 'cccccccc-0000-4000-8000-0000000000d2', 'Waiting', 'wait@test.local', 'waitlisted', 'self', NULL, NULL, NULL, NULL, NULL);
INSERT INTO check_ins (registration_id, event_id)
VALUES ('dddddddd-0000-4000-8000-0000000000d2', 'bbbbbbbb-0000-4000-8000-0000000000d1');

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

CREATE FUNCTION pg_temp.cancel(id text) RETURNS text
  LANGUAGE sql AS $$
  SELECT pg_temp.try(format('SELECT * FROM app.cancel_self(%L, %L)', id,
    'bbbbbbbb-0000-4000-8000-0000000000d1'))
$$;

CREATE FUNCTION pg_temp.can(id text) RETURNS text
  LANGUAGE sql AS $$
  SELECT app.can_cancel_self(id::uuid, 'bbbbbbbb-0000-4000-8000-0000000000d1')::text
$$;

-- As a visitor, as the ticket page calls it.
SET LOCAL ROLE app_user;

SELECT pg_temp.expect('can: free', pg_temp.can('dddddddd-0000-4000-8000-0000000000d1'), 'true');
SELECT pg_temp.expect('can: checked in', pg_temp.can('dddddddd-0000-4000-8000-0000000000d2'), 'false');
SELECT pg_temp.expect('can: team', pg_temp.can('dddddddd-0000-4000-8000-0000000000d3'), 'false');
SELECT pg_temp.expect('can: paid', pg_temp.can('dddddddd-0000-4000-8000-0000000000d4'), 'false');
SELECT pg_temp.expect('can: waiting', pg_temp.can('dddddddd-0000-4000-8000-0000000000d5'), 'true');

SELECT pg_temp.expect('checked in', pg_temp.cancel('dddddddd-0000-4000-8000-0000000000d2'), 'cancel: checked in');
SELECT pg_temp.expect('team member', pg_temp.cancel('dddddddd-0000-4000-8000-0000000000d3'), 'cancel: team');
SELECT pg_temp.expect('paid', pg_temp.cancel('dddddddd-0000-4000-8000-0000000000d4'), 'cancel: paid');
SELECT pg_temp.expect('wrong event', pg_temp.try(format('SELECT * FROM app.cancel_self(%L, %L)',
  'dddddddd-0000-4000-8000-0000000000d1', 'bbbbbbbb-0000-4000-8000-000000000000')), 'cancel: gone');
SELECT pg_temp.expect('free', pg_temp.cancel('dddddddd-0000-4000-8000-0000000000d1'), 'ok');
SELECT pg_temp.expect('twice', pg_temp.cancel('dddddddd-0000-4000-8000-0000000000d1'), 'cancel: gone');
SELECT pg_temp.expect('complimentary', pg_temp.cancel('dddddddd-0000-4000-8000-0000000000d6'), 'ok');
SELECT pg_temp.expect('leaves the waiting list', pg_temp.cancel('dddddddd-0000-4000-8000-0000000000d5'), 'ok');

RESET ROLE;
SELECT pg_temp.expect('statuses',
  (SELECT string_agg(attendee_email || '=' || status, ',' ORDER BY attendee_email)
     FROM registrations WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000d1'),
  'comp@test.local=cancelled,free@test.local=cancelled,in@test.local=confirmed,paid@test.local=confirmed,team@test.local=confirmed,wait@test.local=cancelled');
SELECT pg_temp.expect('audited',
  (SELECT count(*)::text FROM audit_log WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000d1'
     AND action = 'guest.self_cancel'), '3');

-- Once it starts, no one cancels.
UPDATE events SET starts_at = now() - interval '1 minute' WHERE id = 'bbbbbbbb-0000-4000-8000-0000000000d1';
SET LOCAL ROLE app_user;
SELECT pg_temp.expect('started', pg_temp.cancel('dddddddd-0000-4000-8000-0000000000d3'), 'cancel: started');

ROLLBACK;
