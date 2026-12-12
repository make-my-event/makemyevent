-- Deleting your own account (20261219100000_account_deletion): refused while
-- a ticket is ahead, an event is live, an organization is owned or a
-- withdrawal is open; otherwise everything personal goes and the money
-- records stay under an anonymous row. Rolled back.
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-0000000000a1', 'del-me@test.local', 'Leaving'),
  ('aaaaaaaa-0000-4000-8000-0000000000a2', 'del-host@test.local', 'Host');

-- Someone else's event, over: Leaving went free once and paid once, and
-- helped on its team.
INSERT INTO events (id, host_user_id, slug, title, time_zone, starts_at, ends_at, venue_name)
VALUES ('bbbbbbbb-0000-4000-8000-0000000000a1', 'aaaaaaaa-0000-4000-8000-0000000000a2',
  'del-past', 'Past', 'Asia/Kolkata', now() + interval '1 day', now() + interval '2 days', 'Hall');
UPDATE events SET status = 'published', currency = 'INR'
 WHERE id = 'bbbbbbbb-0000-4000-8000-0000000000a1';
INSERT INTO ticket_types (id, event_id, name) VALUES
  ('cccccccc-0000-4000-8000-0000000000a1', 'bbbbbbbb-0000-4000-8000-0000000000a1', 'Pass');
INSERT INTO registrations (id, event_id, ticket_type_id, attendee_name, attendee_email,
  source, user_id) VALUES
  ('dddddddd-0000-4000-8000-0000000000a1', 'bbbbbbbb-0000-4000-8000-0000000000a1',
   'cccccccc-0000-4000-8000-0000000000a1', 'Leaving', 'del-me@test.local', 'invite',
   'aaaaaaaa-0000-4000-8000-0000000000a1'),
  ('dddddddd-0000-4000-8000-0000000000a2', 'bbbbbbbb-0000-4000-8000-0000000000a1',
   'cccccccc-0000-4000-8000-0000000000a1', 'Leaving', 'del-me@test.local', 'paid',
   'aaaaaaaa-0000-4000-8000-0000000000a1');
INSERT INTO registration_answers (registration_id, event_id, field_id, value)
SELECT r.id, 'bbbbbbbb-0000-4000-8000-0000000000a1', f.id, '"x"'
  FROM form_fields f, registrations r
 WHERE f.event_id = 'bbbbbbbb-0000-4000-8000-0000000000a1'
   AND r.event_id = f.event_id
   AND f.position = (SELECT min(position) FROM form_fields
                      WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000a1');
INSERT INTO orders (event_id, ticket_type_id, purchaser_name, purchaser_email,
  purchaser_phone, currency, fee_paid_by, price_minor, gateway_fee_minor,
  platform_fee_minor, total_minor, organizer_share_minor, status, expires_at,
  registration_id, paid_at, cf_payment_id, user_id)
VALUES ('bbbbbbbb-0000-4000-8000-0000000000a1', 'cccccccc-0000-4000-8000-0000000000a1',
  'Leaving', 'del-me@test.local', '+919999999999', 'INR', 'guest', 10000, 200, 300,
  10500, 10000, 'paid', now() + interval '1 hour',
  'dddddddd-0000-4000-8000-0000000000a2', now(), 'del-check-payment',
  'aaaaaaaa-0000-4000-8000-0000000000a1');
INSERT INTO event_members (event_id, email, display_name, role, user_id, joined_at)
VALUES ('bbbbbbbb-0000-4000-8000-0000000000a1', 'del-me@test.local', 'Leaving',
  'volunteer', 'aaaaaaaa-0000-4000-8000-0000000000a1', now());
INSERT INTO payout_details (user_id, method, holder_name, destination_hint,
  destination_secret, destination_fingerprint)
VALUES ('aaaaaaaa-0000-4000-8000-0000000000a1', 'upi', 'Leaving', 'le••••@upi', 'c',
  'FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF');
-- An empty draft of their own.
INSERT INTO events (id, host_user_id, slug, title) VALUES
  ('bbbbbbbb-0000-4000-8000-0000000000a2', 'aaaaaaaa-0000-4000-8000-0000000000a1',
   'del-draft', 'Draft');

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

CREATE FUNCTION pg_temp.as_me() RETURNS void LANGUAGE sql AS $$
  SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-0000000000a1', true),
         set_config('app.aal', 'aal2', true);
$$;

-- The event is still ahead: they hold a ticket to it.
SELECT pg_temp.as_me();
SET LOCAL ROLE app_user;
SELECT pg_temp.expect('a ticket ahead',
  pg_temp.try('SELECT app.delete_my_account()'), 'account: ticket_ahead');
RESET ROLE;

-- Over now. A live event of their own, an organization and an open
-- withdrawal each refuse it, and are all named at once.
UPDATE events SET starts_at = now() - interval '3 hours', ends_at = now() - interval '1 hour'
 WHERE id = 'bbbbbbbb-0000-4000-8000-0000000000a1';
INSERT INTO events (id, host_user_id, slug, title) VALUES
  ('bbbbbbbb-0000-4000-8000-0000000000a3', 'aaaaaaaa-0000-4000-8000-0000000000a1',
   'del-team-draft', 'Draft with a team');
INSERT INTO event_members (event_id, email, display_name, role) VALUES
  ('bbbbbbbb-0000-4000-8000-0000000000a3', 'helper@test.local', 'helper@test.local',
   'organizer');
INSERT INTO organizations (id, owner_user_id, handle, name) VALUES
  ('eeeeeeee-0000-4000-8000-0000000000a1', 'aaaaaaaa-0000-4000-8000-0000000000a1',
   'del-check-org', 'Org');
SET LOCAL ROLE app_user;
SELECT pg_temp.expect('a live event and an organization',
  pg_temp.try('SELECT app.delete_my_account()'),
  'account: hosts_event,owns_organization');
RESET ROLE;
DELETE FROM event_members WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000a3';
DELETE FROM organizations WHERE id = 'eeeeeeee-0000-4000-8000-0000000000a1';

-- Now nothing stands in the way.
SET LOCAL ROLE app_user;
SELECT pg_temp.expect('deleted',
  pg_temp.try('SELECT app.delete_my_account()'), 'ok');
RESET ROLE;

SELECT pg_temp.expect('the row stays, anonymous',
  (SELECT email || '|' || display_name FROM users
    WHERE id = 'aaaaaaaa-0000-4000-8000-0000000000a1'),
  'deleted-aaaaaaaa-0000-4000-8000-0000000000a1@deleted.invalid|Deleted user');
SELECT pg_temp.expect('their empty drafts are gone',
  (SELECT count(*)::text FROM events
    WHERE host_user_id = 'aaaaaaaa-0000-4000-8000-0000000000a1'), '0');
SELECT pg_temp.expect('the free registration is gone, the paid one kept and unlinked',
  (SELECT string_agg(id::text || ':' || coalesce(user_id::text, '-'), ',')
     FROM registrations WHERE attendee_email = 'del-me@test.local'),
  'dddddddd-0000-4000-8000-0000000000a2:-');
SELECT pg_temp.expect('no answers left',
  (SELECT count(*)::text FROM registration_answers
    WHERE registration_id IN ('dddddddd-0000-4000-8000-0000000000a1',
                              'dddddddd-0000-4000-8000-0000000000a2')), '0');
SELECT pg_temp.expect('the order is kept, unlinked',
  (SELECT status || ':' || coalesce(user_id::text, '-') FROM orders
    WHERE cf_payment_id = 'del-check-payment'), 'paid:-');
SELECT pg_temp.expect('off every team',
  (SELECT count(*)::text FROM event_members
    WHERE user_id = 'aaaaaaaa-0000-4000-8000-0000000000a1'), '0');
SELECT pg_temp.expect('payout details gone',
  (SELECT count(*)::text FROM payout_details
    WHERE user_id = 'aaaaaaaa-0000-4000-8000-0000000000a1'), '0');
SELECT pg_temp.expect('in the audit log',
  (SELECT details->>'registrations_erased' || '/' || (details->>'paid_registrations_kept')
     FROM audit_log WHERE action = 'account.delete'
      AND actor_id = 'aaaaaaaa-0000-4000-8000-0000000000a1'), '1/1');

-- Once is enough.
SET LOCAL ROLE app_user;
SELECT pg_temp.expect('twice',
  pg_temp.try('SELECT app.delete_my_account()'), 'account: gone');
-- Signed out, nothing.
SELECT set_config('app.user_id', '', true);
SELECT pg_temp.expect('signed out',
  pg_temp.try('SELECT app.delete_my_account()'), 'account: signed out');
RESET ROLE;

ROLLBACK;
