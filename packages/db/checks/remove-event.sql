-- Removing an event that is over (20261204120000_remove_event): only its
-- owner, at the second step, and only once it is over; it erases the
-- guests who didn't pay, every answer, the team; keeps the paid guest and
-- their order; hides the event; and says so in the audit log. Rolled back.
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-000000000041', 'remove-host@test.local', 'Host'),
  ('aaaaaaaa-0000-4000-8000-000000000042', 'remove-admin@test.local', 'Admin');
-- One event that is over, one still ahead; both published.
INSERT INTO events (id, host_user_id, slug, title, time_zone, starts_at, ends_at, venue_name)
VALUES
  ('bbbbbbbb-0000-4000-8000-000000000041', 'aaaaaaaa-0000-4000-8000-000000000041',
   'remove-past', 'Past', 'Asia/Kolkata', now() + interval '1 day',
   now() + interval '2 days', 'Hall'),
  ('bbbbbbbb-0000-4000-8000-000000000042', 'aaaaaaaa-0000-4000-8000-000000000041',
   'remove-ahead', 'Ahead', 'Asia/Kolkata', now() + interval '1 day',
   now() + interval '2 days', 'Hall');
UPDATE events SET status = 'published', currency = 'INR'
 WHERE id IN ('bbbbbbbb-0000-4000-8000-000000000041', 'bbbbbbbb-0000-4000-8000-000000000042');
INSERT INTO ticket_types (id, event_id, name) VALUES
  ('cccccccc-0000-4000-8000-000000000041', 'bbbbbbbb-0000-4000-8000-000000000041', 'Pass');

-- A guest who didn't pay, with an answer; one who did, with their order.
INSERT INTO registrations (id, event_id, ticket_type_id, attendee_name, attendee_email, source)
VALUES
  ('dddddddd-0000-4000-8000-000000000041', 'bbbbbbbb-0000-4000-8000-000000000041',
   'cccccccc-0000-4000-8000-000000000041', 'Free', 'free@test.local', 'invite'),
  ('dddddddd-0000-4000-8000-000000000042', 'bbbbbbbb-0000-4000-8000-000000000041',
   'cccccccc-0000-4000-8000-000000000041', 'Paid', 'paid@test.local', 'paid');
INSERT INTO registration_answers (registration_id, event_id, field_id, value)
SELECT 'dddddddd-0000-4000-8000-000000000041', 'bbbbbbbb-0000-4000-8000-000000000041', f.id, '"x"'
  FROM form_fields f WHERE f.event_id = 'bbbbbbbb-0000-4000-8000-000000000041'
 ORDER BY f.position LIMIT 1;
INSERT INTO orders (event_id, ticket_type_id, purchaser_name, purchaser_email,
  purchaser_phone, currency, fee_paid_by, price_minor, gateway_fee_minor,
  platform_fee_minor, total_minor, organizer_share_minor, status, expires_at,
  registration_id, paid_at, cf_payment_id)
VALUES ('bbbbbbbb-0000-4000-8000-000000000041', 'cccccccc-0000-4000-8000-000000000041',
  'Paid', 'paid@test.local', '+919999999999', 'INR', 'guest', 10000, 200, 300,
  10500, 10000, 'paid', now() + interval '1 hour',
  'dddddddd-0000-4000-8000-000000000042', now(), 'remove-check-payment');
INSERT INTO event_members (event_id, email, display_name, role)
VALUES ('bbbbbbbb-0000-4000-8000-000000000041', 'remove-admin@test.local', 'Admin', 'admin');
UPDATE event_members SET user_id = 'aaaaaaaa-0000-4000-8000-000000000042', joined_at = now()
 WHERE email = 'remove-admin@test.local';

-- A sorry email and a certificate are scheduled, not yet sent
-- (20270109120000_removed_event_stops_jobs).
INSERT INTO post_event_emails (event_id, kind, subject, content, send_at) VALUES
  ('bbbbbbbb-0000-4000-8000-000000000041', 'missed', 'Sorry we missed you',
   '{"heading":"Sorry","paragraphs":[[{"text":"Hi"}]],"button":null,"signoff":"Team"}',
   now() + interval '1 day');
INSERT INTO certificates (event_id, name, send_mode) VALUES
  ('bbbbbbbb-0000-4000-8000-000000000041', 'Attended', 'after_end');

-- Now it is over: it ended an hour ago.
UPDATE events SET starts_at = now() - interval '3 hours', ends_at = now() - interval '1 hour'
 WHERE id = 'bbbbbbbb-0000-4000-8000-000000000041';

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

CREATE FUNCTION pg_temp.remove(event text) RETURNS text
  LANGUAGE sql AS $$
  SELECT pg_temp.try(format('SELECT app.remove_event(%L)', event))
$$;

GRANT EXECUTE ON FUNCTION pg_temp.try(text), pg_temp.expect(text, text, text),
  pg_temp.remove(text) TO app_user;

SET LOCAL ROLE app_user;

-- An admin can't; nor the owner without the second step.
SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-000000000042', true),
       set_config('app.aal', 'aal2', true);
SELECT pg_temp.expect('admin removes',
  pg_temp.remove('bbbbbbbb-0000-4000-8000-000000000041'), 'remove: not yours');
SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-000000000041', true),
       set_config('app.aal', 'aal1', true);
SELECT pg_temp.expect('owner at the first step',
  pg_temp.remove('bbbbbbbb-0000-4000-8000-000000000041'), 'remove: two-step');

SELECT set_config('app.aal', 'aal2', true);
SELECT pg_temp.expect('event still ahead',
  pg_temp.remove('bbbbbbbb-0000-4000-8000-000000000042'), 'remove: not over');
SELECT pg_temp.expect('event that is over',
  pg_temp.remove('bbbbbbbb-0000-4000-8000-000000000041'), 'ok');

-- Hidden from its owner too.
SELECT pg_temp.expect('owner sees it',
  (SELECT count(*)::text FROM events WHERE id = 'bbbbbbbb-0000-4000-8000-000000000041'), '0');
SELECT pg_temp.expect('removed twice',
  pg_temp.remove('bbbbbbbb-0000-4000-8000-000000000041'), 'remove: not yours');

RESET ROLE;

SELECT pg_temp.expect('guests left',
  (SELECT string_agg(attendee_name, ',') FROM registrations
    WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000041'), 'Paid');
SELECT pg_temp.expect('answers left',
  (SELECT count(*)::text FROM registration_answers
    WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000041'), '0');
SELECT pg_temp.expect('team left',
  (SELECT count(*)::text FROM event_members
    WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000041'), '0');
SELECT pg_temp.expect('order kept',
  (SELECT status FROM orders WHERE cf_payment_id = 'remove-check-payment'), 'paid');
SELECT pg_temp.expect('audit line',
  (SELECT details->>'guests_erased' FROM audit_log
    WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000041' AND action = 'event.removed'), '1');

-- Removing it turned off what was waiting to go out, and the jobs can see
-- that it was removed.
SELECT pg_temp.expect('sorry email off',
  (SELECT count(*)::text FROM post_event_emails
    WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000041' AND send_at IS NOT NULL), '0');
SELECT pg_temp.expect('certificate off',
  (SELECT count(*)::text FROM certificates
    WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000041' AND send_mode IS NOT NULL), '0');
SET LOCAL ROLE app_event_mail;
SELECT pg_temp.expect('the mail job sees it was removed',
  (SELECT (removed_at IS NOT NULL)::text FROM events
    WHERE id = 'bbbbbbbb-0000-4000-8000-000000000041'), 'true');
RESET ROLE;
SET LOCAL ROLE app_certificates;
SELECT pg_temp.expect('the certificate job sees it was removed',
  (SELECT (removed_at IS NOT NULL)::text FROM events
    WHERE id = 'bbbbbbbb-0000-4000-8000-000000000041'), 'true');
RESET ROLE;

ROLLBACK;
