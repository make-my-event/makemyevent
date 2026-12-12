-- Retention (20261219110000_retention): only app_retention runs it; an
-- unused account is erased only 48 hours after its warning, and not while
-- it still owns something; old events lose their guests' data, old orders
-- their names and contacts, and the money stays. Rolled back.
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-0000000000b1', 'ret-idle@test.local', 'Idle'),
  ('aaaaaaaa-0000-4000-8000-0000000000b2', 'ret-host@test.local', 'Host');

-- An event that ended four years ago: a free guest and a paid one, paid
-- nine years ago (the dates only need to be old enough).
INSERT INTO events (id, host_user_id, slug, title, time_zone, starts_at, ends_at, venue_name)
VALUES ('bbbbbbbb-0000-4000-8000-0000000000b1', 'aaaaaaaa-0000-4000-8000-0000000000b2',
  'ret-old', 'Old', 'Asia/Kolkata', now() + interval '1 day', now() + interval '2 days', 'Hall');
UPDATE events SET status = 'published', currency = 'INR'
 WHERE id = 'bbbbbbbb-0000-4000-8000-0000000000b1';
INSERT INTO ticket_types (id, event_id, name) VALUES
  ('cccccccc-0000-4000-8000-0000000000b1', 'bbbbbbbb-0000-4000-8000-0000000000b1', 'Pass');
INSERT INTO registrations (id, event_id, ticket_type_id, attendee_name, attendee_email, source)
VALUES
  ('dddddddd-0000-4000-8000-0000000000b1', 'bbbbbbbb-0000-4000-8000-0000000000b1',
   'cccccccc-0000-4000-8000-0000000000b1', 'Free', 'ret-free@test.local', 'invite'),
  ('dddddddd-0000-4000-8000-0000000000b2', 'bbbbbbbb-0000-4000-8000-0000000000b1',
   'cccccccc-0000-4000-8000-0000000000b1', 'Paid', 'ret-paid@test.local', 'paid');
INSERT INTO orders (event_id, ticket_type_id, purchaser_name, purchaser_email,
  purchaser_phone, currency, fee_paid_by, price_minor, gateway_fee_minor,
  platform_fee_minor, total_minor, organizer_share_minor, status, expires_at,
  registration_id, paid_at, cf_payment_id)
VALUES ('bbbbbbbb-0000-4000-8000-0000000000b1', 'cccccccc-0000-4000-8000-0000000000b1',
  'Paid', 'ret-paid@test.local', '+919999999999', 'INR', 'guest', 10000, 200, 300,
  10500, 10000, 'paid', now() + interval '1 hour',
  'dddddddd-0000-4000-8000-0000000000b2', now(), 'ret-check-payment');
UPDATE events SET starts_at = now() - interval '4 years 1 day',
  ends_at = now() - interval '4 years'
 WHERE id = 'bbbbbbbb-0000-4000-8000-0000000000b1';
UPDATE orders SET paid_at = now() - interval '9 years'
 WHERE cf_payment_id = 'ret-check-payment';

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
EXCEPTION
  WHEN insufficient_privilege THEN RETURN 'denied';
  WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS message = MESSAGE_TEXT;
    RETURN message;
END
$$;

-- Nobody else may run it, a signed-in person included.
SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-0000000000b2', true),
       set_config('app.aal', 'aal2', true);
SET LOCAL ROLE app_user;
SELECT pg_temp.expect('not as a person',
  pg_temp.try($$SELECT app.retention_erase_events(10)$$), 'denied');
SELECT pg_temp.expect('not as a person, accounts',
  pg_temp.try($$SELECT app.retention_erase('aaaaaaaa-0000-4000-8000-0000000000b1')$$),
  'denied');
RESET ROLE;
SELECT set_config('app.user_id', '', true);

SET LOCAL ROLE app_retention;

-- Accounts: not before a warning, not until 48 hours after it.
SELECT pg_temp.expect('not warned',
  app.retention_erase('aaaaaaaa-0000-4000-8000-0000000000b1'), 'not_warned');
SELECT pg_temp.expect('warned once',
  app.retention_warn('aaaaaaaa-0000-4000-8000-0000000000b1', 'ret-idle@test.local')::text, 'true');
SELECT pg_temp.expect('the email goes once',
  app.retention_warn('aaaaaaaa-0000-4000-8000-0000000000b1', 'ret-idle@test.local')::text, 'false');
SELECT pg_temp.expect('too soon',
  app.retention_erase('aaaaaaaa-0000-4000-8000-0000000000b1'), 'not_warned');
RESET ROLE;
UPDATE users SET inactivity_warned_at = now() - interval '49 hours'
 WHERE id IN ('aaaaaaaa-0000-4000-8000-0000000000b1', 'aaaaaaaa-0000-4000-8000-0000000000b2');
SET LOCAL ROLE app_retention;
SELECT pg_temp.expect('someone who hosts a live event is left',
  app.retention_erase('aaaaaaaa-0000-4000-8000-0000000000b2'), 'blocked: hosts_event');
SELECT pg_temp.expect('erased',
  app.retention_erase('aaaaaaaa-0000-4000-8000-0000000000b1'), 'erased');
SELECT pg_temp.expect('once',
  app.retention_erase('aaaaaaaa-0000-4000-8000-0000000000b1'), 'gone');
-- Someone with no row yet is warned all the same.
SELECT pg_temp.expect('no row yet',
  app.retention_warn('aaaaaaaa-0000-4000-8000-0000000000b9', 'Ret-New@test.local')::text,
  'true');
SELECT pg_temp.expect('the warned',
  (SELECT string_agg(w::text, ',' ORDER BY w::text) FROM app.retention_warned() w
    WHERE w::text LIKE 'aaaaaaaa-0000-4000-8000-0000000000b%'),
  'aaaaaaaa-0000-4000-8000-0000000000b2,aaaaaaaa-0000-4000-8000-0000000000b9');
-- Signing in again clears a warning.
SELECT app.retention_clear('aaaaaaaa-0000-4000-8000-0000000000b2');
RESET ROLE;
SELECT pg_temp.expect('anonymous',
  (SELECT display_name FROM users WHERE id = 'aaaaaaaa-0000-4000-8000-0000000000b1'),
  'Deleted user');
SELECT pg_temp.expect('warning cleared',
  (SELECT coalesce(inactivity_warned_at::text, '-') FROM users
    WHERE id = 'aaaaaaaa-0000-4000-8000-0000000000b2'), '-');

-- Events and orders.
SET LOCAL ROLE app_retention;
SELECT pg_temp.expect('one old event', app.retention_erase_events(10)::text, '1');
SELECT pg_temp.expect('not twice', app.retention_erase_events(10)::text, '0');
SELECT pg_temp.expect('one old order', app.retention_erase_orders(10)::text, '1');
SELECT pg_temp.expect('orders not twice', app.retention_erase_orders(10)::text, '0');
RESET ROLE;

SELECT pg_temp.expect('the free guest is gone, the paid one kept, renamed',
  (SELECT string_agg(attendee_name, ',') FROM registrations
    WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000b1'), 'Erased');
SELECT pg_temp.expect('the order keeps its money, not its contacts',
  (SELECT format('%s|%s|%s', purchaser_name, purchaser_phone, total_minor)
     FROM orders WHERE cf_payment_id = 'ret-check-payment'),
  'Erased|+00000000|10500');
SELECT pg_temp.expect('in the audit log',
  (SELECT string_agg(action, ',' ORDER BY id) FROM audit_log
    WHERE action LIKE 'retention.%'),
  'retention.warn,retention.erase_account,retention.warn,retention.erase_guests,'
  || 'retention.erase_orders');

ROLLBACK;
