-- Refunds (20261221090000_refunds): only those with finance access, two
-- steps, ask; every rule holds whatever the app sends; amounts split fees
-- exactly; a seat is refunded once and stays cancelled; the organizer's
-- balance covers what they pay; only Cashfree's record ends a refund, once;
-- the ledger balances. Rolled back.
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-0000000000c1', 'rf-host@test.local', 'Host'),
  ('aaaaaaaa-0000-4000-8000-0000000000c2', 'rf-volunteer@test.local', 'Volunteer');

INSERT INTO events (id, host_user_id, slug, title, currency, time_zone,
  starts_at, ends_at, venue_name, published_at) VALUES
  ('bbbbbbbb-0000-4000-8000-0000000000c1', 'aaaaaaaa-0000-4000-8000-0000000000c1',
   'rf-check', 'Refunds', 'INR', 'Asia/Kolkata', now() + interval '10 days',
   now() + interval '10 days 4 hours', 'Hall', now() - interval '1 hour'),
  ('bbbbbbbb-0000-4000-8000-0000000000d1', 'aaaaaaaa-0000-4000-8000-0000000000c1',
   'rf-old', 'Refunds, long ago', 'INR', 'Asia/Kolkata', now() - interval '7 months',
   now() - interval '7 months' + interval '4 hours', 'Hall', NULL);
INSERT INTO event_members (event_id, email, display_name, role, user_id, joined_at) VALUES
  ('bbbbbbbb-0000-4000-8000-0000000000c1', 'rf-volunteer@test.local', 'Volunteer',
   'volunteer', 'aaaaaaaa-0000-4000-8000-0000000000c2', now());
INSERT INTO ticket_types (id, event_id, name, price_minor) VALUES
  ('cccccccc-0000-4000-8000-0000000000c1', 'bbbbbbbb-0000-4000-8000-0000000000c1',
   'Paid', 50000),
  ('cccccccc-0000-4000-8000-0000000000d1', 'bbbbbbbb-0000-4000-8000-0000000000d1',
   'Paid', 50000);

-- A: three places booked together, the guest paying ₹35.41 + ₹24.61 of fees
-- on top (they don't split evenly in three); settled.
-- B: a team of two, the organizer absorbing ₹23.61 + ₹16.41.
-- C: paid, but no place was left.
-- D: paid seven months ago, for another event.
INSERT INTO orders (id, event_id, ticket_type_id, purchaser_name, purchaser_email,
  purchaser_phone, currency, fee_paid_by, price_minor, gateway_fee_minor,
  platform_fee_minor, total_minor, organizer_share_minor, quantity, team,
  expires_at, status, paid_at, cf_payment_id) VALUES
  ('ffffffff-0000-4000-8000-0000000000a1', 'bbbbbbbb-0000-4000-8000-0000000000c1',
   'cccccccc-0000-4000-8000-0000000000c1', 'Asha', 'rf-a@test.local', '+919999999999',
   'INR', 'guest', 50000, 3541, 2461, 156002, 150000, 3, NULL,
   now() - interval '3 days', 'paid_no_place', now() - interval '3 days', 'rf-pay-a'),
  ('ffffffff-0000-4000-8000-0000000000b1', 'bbbbbbbb-0000-4000-8000-0000000000c1',
   'cccccccc-0000-4000-8000-0000000000c1', 'Bala', 'rf-b@test.local', '+919999999999',
   'INR', 'organizer', 50000, 2361, 1641, 100000, 95998, 2,
   '{"name": "Rockets", "members": [{"name": "Mira", "email": "rf-b2@test.local"}]}',
   now() - interval '2 days', 'paid_no_place', now() - interval '2 days', 'rf-pay-b'),
  ('ffffffff-0000-4000-8000-0000000000c1', 'bbbbbbbb-0000-4000-8000-0000000000c1',
   'cccccccc-0000-4000-8000-0000000000c1', 'Chen', 'rf-c@test.local', '+919999999999',
   'INR', 'guest', 50000, 1180, 820, 52000, 50000, 1, NULL,
   now() - interval '1 day', 'paid_no_place', now() - interval '1 day', 'rf-pay-c'),
  ('ffffffff-0000-4000-8000-0000000000d1', 'bbbbbbbb-0000-4000-8000-0000000000d1',
   'cccccccc-0000-4000-8000-0000000000d1', 'Dev', 'rf-d@test.local', '+919999999999',
   'INR', 'guest', 50000, 1180, 820, 52000, 50000, 1, NULL,
   now() - interval '7 months', 'paid_no_place', now() - interval '7 months', 'rf-pay-d');

INSERT INTO registrations (id, event_id, ticket_type_id, attendee_name,
  attendee_email, status, source, booking_id, booking_seat, team_name) VALUES
  ('eeeeeeee-0000-4000-8000-0000000000a1', 'bbbbbbbb-0000-4000-8000-0000000000c1',
   'cccccccc-0000-4000-8000-0000000000c1', 'Asha', 'rf-a@test.local', 'confirmed',
   'paid', 'ffffffff-0000-4000-8000-0000000000a1', 1, NULL),
  ('eeeeeeee-0000-4000-8000-0000000000a2', 'bbbbbbbb-0000-4000-8000-0000000000c1',
   'cccccccc-0000-4000-8000-0000000000c1', 'Asha', 'rf-a@test.local', 'confirmed',
   'paid', 'ffffffff-0000-4000-8000-0000000000a1', 2, NULL),
  ('eeeeeeee-0000-4000-8000-0000000000a3', 'bbbbbbbb-0000-4000-8000-0000000000c1',
   'cccccccc-0000-4000-8000-0000000000c1', 'Asha', 'rf-a@test.local', 'confirmed',
   'paid', 'ffffffff-0000-4000-8000-0000000000a1', 3, NULL),
  ('eeeeeeee-0000-4000-8000-0000000000b1', 'bbbbbbbb-0000-4000-8000-0000000000c1',
   'cccccccc-0000-4000-8000-0000000000c1', 'Bala', 'rf-b@test.local', 'confirmed',
   'paid', 'ffffffff-0000-4000-8000-0000000000b1', 1, 'Rockets'),
  ('eeeeeeee-0000-4000-8000-0000000000b2', 'bbbbbbbb-0000-4000-8000-0000000000c1',
   'cccccccc-0000-4000-8000-0000000000c1', 'Mira', 'rf-b2@test.local', 'confirmed',
   'paid', 'ffffffff-0000-4000-8000-0000000000b1', 2, 'Rockets'),
  ('eeeeeeee-0000-4000-8000-0000000000d1', 'bbbbbbbb-0000-4000-8000-0000000000d1',
   'cccccccc-0000-4000-8000-0000000000d1', 'Dev', 'rf-d@test.local', 'confirmed',
   'paid', NULL, NULL, NULL);

UPDATE orders SET status = 'paid', registration_id = 'eeeeeeee-0000-4000-8000-0000000000a1',
       settled_at = now() - interval '1 day', cf_settlement_id = 'rf-settle-a',
       settled_minor = 152000, cashfree_charges_minor = 4002
 WHERE id = 'ffffffff-0000-4000-8000-0000000000a1';
UPDATE orders SET status = 'paid', registration_id = 'eeeeeeee-0000-4000-8000-0000000000b1'
 WHERE id = 'ffffffff-0000-4000-8000-0000000000b1';
UPDATE orders SET status = 'paid', registration_id = 'eeeeeeee-0000-4000-8000-0000000000d1'
 WHERE id = 'ffffffff-0000-4000-8000-0000000000d1';

-- What settling each payment wrote (app.settle_payment).
INSERT INTO ledger_entries (order_id, event_id, account, amount_minor, currency)
SELECT o.id, o.event_id, a, m, 'INR'
FROM orders o,
LATERAL (VALUES ('cashfree_receivable', o.total_minor),
                ('gateway_fee', -o.gateway_fee_minor),
                ('platform_fee', -o.platform_fee_minor),
                ('organizer_payable', -o.organizer_share_minor)) AS l(a, m)
WHERE o.event_id IN ('bbbbbbbb-0000-4000-8000-0000000000c1',
                     'bbbbbbbb-0000-4000-8000-0000000000d1');

CREATE FUNCTION pg_temp.expect(what text, got text, wanted text) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  IF got IS DISTINCT FROM wanted THEN
    RAISE EXCEPTION '%: got %, wanted %', what, got, wanted;
  END IF;
END
$$;

-- Runs a query and gives its one value, or what refused it.
CREATE FUNCTION pg_temp.try(statement text) RETURNS text
  LANGUAGE plpgsql AS $$
DECLARE
  answer text;
  message text;
BEGIN
  EXECUTE statement INTO answer;
  RETURN coalesce(answer, 'ok');
EXCEPTION
  WHEN insufficient_privilege THEN
    GET STACKED DIAGNOSTICS message = MESSAGE_TEXT;
    RETURN CASE WHEN message LIKE 'refund:%' THEN message ELSE 'denied' END;
  WHEN check_violation OR unique_violation THEN
    GET STACKED DIAGNOSTICS message = CONSTRAINT_NAME;
    RETURN message;
  WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS message = MESSAGE_TEXT;
    RETURN message;
END
$$;

CREATE FUNCTION pg_temp.as_person(who text, aal text DEFAULT 'aal2') RETURNS void
  LANGUAGE sql AS $$
  SELECT set_config('app.user_id', who, true), set_config('app.aal', aal, true);
$$;

-- A refund asked for on Finance: 'ok' (made) or the refusal.
CREATE FUNCTION pg_temp.refund(o text, key text, seats text, kind text) RETURNS text
  LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9a-f-]{36}$' THEN 'ok' ELSE r END
  FROM pg_temp.try(format(
    'SELECT app.request_refund(%L::uuid, %L, %L::smallint[], %L)::text',
    o, key, seats, kind)) r
$$;

GRANT EXECUTE ON FUNCTION pg_temp.expect(text, text, text), pg_temp.try(text),
  pg_temp.as_person(text, text), pg_temp.refund(text, text, text, text)
  TO app_user, app_payments;

SELECT pg_temp.expect('a place''s part of a fee adds up',
  (app.share_of(3541, 0, 1, 3) + app.share_of(3541, 1, 1, 3)
   + app.share_of(3541, 2, 1, 3))::text, '3541');

-- ---- Who may ------------------------------------------------------------

SET LOCAL ROLE app_user;
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000c2');
SELECT pg_temp.expect('a volunteer cannot',
  pg_temp.refund('ffffffff-0000-4000-8000-0000000000a1', 'rf-key-volunteer-01',
    '{2}', 'price'), 'refund: not allowed');
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000c1', 'aal1');
SELECT pg_temp.expect('not with one step',
  pg_temp.refund('ffffffff-0000-4000-8000-0000000000a1', 'rf-key-one-step-001',
    '{2}', 'price'), 'refund: not allowed');
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000c1');
SELECT pg_temp.expect('not the automatic refunds',
  pg_temp.try('SELECT created::text FROM app.queue_auto_refunds(10)'), 'denied');
SELECT pg_temp.expect('not settling',
  pg_temp.try($$SELECT app.settle_refund(gen_random_uuid(), 1::smallint,
    'SUCCESS', NULL, 1, 'INR', NULL)$$), 'denied');
SELECT pg_temp.expect('not writing refunds',
  pg_temp.try($$UPDATE refunds SET amount_minor = 1$$), 'denied');

-- ---- A group, a place at a time -----------------------------------------

SELECT pg_temp.expect('ticket price only, one place',
  pg_temp.refund('ffffffff-0000-4000-8000-0000000000a1', 'rf-key-a-seat2-0001',
    '{2}', 'price'), 'ok');
SELECT pg_temp.expect('pressed twice: asked once',
  pg_temp.refund('ffffffff-0000-4000-8000-0000000000a1', 'rf-key-a-seat2-0001',
    '{2}', 'price'), 'ok');
SELECT pg_temp.expect('one refund made',
  (SELECT count(*)::text FROM refunds), '1');
SELECT pg_temp.expect('price only: the price, all of it the organizer''s',
  (SELECT amount_minor || '/' || organizer_minor FROM refunds), '50000/50000');
SELECT pg_temp.expect('its place is cancelled',
  (SELECT status FROM registrations WHERE id = 'eeeeeeee-0000-4000-8000-0000000000a2'),
  'cancelled');
SELECT pg_temp.expect('the order says what went back',
  (SELECT refunded_minor || '/' || refunded_organizer_minor || '/' || refunded_places
   FROM orders WHERE id = 'ffffffff-0000-4000-8000-0000000000a1'), '50000/50000/1');
SELECT pg_temp.expect('a seat once',
  pg_temp.refund('ffffffff-0000-4000-8000-0000000000a1', 'rf-key-a-seat2-0002',
    '{2}', 'full'), 'refund: bad places');
SELECT pg_temp.expect('no seat 4',
  pg_temp.refund('ffffffff-0000-4000-8000-0000000000a1', 'rf-key-a-seat4-0001',
    '{4}', 'full'), 'refund: bad places');
SELECT pg_temp.expect('the same seat twice',
  pg_temp.refund('ffffffff-0000-4000-8000-0000000000a1', 'rf-key-a-twice-0001',
    '{1,1}', 'full'), 'refund: bad places');
SELECT pg_temp.expect('the key is another order''s',
  pg_temp.refund('ffffffff-0000-4000-8000-0000000000b1', 'rf-key-a-seat2-0001',
    '{1,2}', 'full'), 'refund: bad key');
SELECT pg_temp.expect('the refunded place stays cancelled',
  pg_temp.try($$UPDATE registrations SET status = 'confirmed'
    WHERE id = 'eeeeeeee-0000-4000-8000-0000000000a2'$$), 'refund: refunded place');

-- ---- A team, whole ------------------------------------------------------

SELECT pg_temp.expect('a team member alone',
  pg_temp.refund('ffffffff-0000-4000-8000-0000000000b1', 'rf-key-b-seat1-0001',
    '{1}', 'full'), 'refund: whole team');
SELECT pg_temp.expect('price only where the organizer absorbs the fees',
  pg_temp.refund('ffffffff-0000-4000-8000-0000000000b1', 'rf-key-b-price-0001',
    '{1,2}', 'price'), 'refund: bad kind');
SELECT pg_temp.expect('the whole team, in full',
  pg_temp.refund('ffffffff-0000-4000-8000-0000000000b1', 'rf-key-b-whole-0001',
    '{1,2}', 'full'), 'ok');
SELECT pg_temp.expect('what the guest paid; the platform fee comes back',
  (SELECT amount_minor || '/' || organizer_minor FROM refunds
   WHERE idempotency_key = 'rf-key-b-whole-0001'), '100000/98359');
SELECT pg_temp.expect('both places cancelled',
  (SELECT count(*)::text FROM registrations
   WHERE booking_id = 'ffffffff-0000-4000-8000-0000000000b1' AND status = 'cancelled'), '2');

-- ---- The balance --------------------------------------------------------

-- Left: 150000 + 95998 - 50000 - 98359 = 97639.
SELECT pg_temp.expect('more than the balance',
  pg_temp.refund('ffffffff-0000-4000-8000-0000000000a1', 'rf-key-a-seat13-001',
    '{1,3}', 'full'), 'refund: balance');
SELECT pg_temp.expect('a place in full',
  pg_temp.refund('ffffffff-0000-4000-8000-0000000000a1', 'rf-key-a-seat1-0001',
    '{1}', 'full'), 'ok');
SELECT pg_temp.expect('its parts: price, gateway and platform fee',
  (SELECT amount_minor || '/' || organizer_minor FROM refunds
   WHERE idempotency_key = 'rf-key-a-seat1-0001'), '52000/51180');
SELECT pg_temp.expect('the last place is more than is left',
  pg_temp.refund('ffffffff-0000-4000-8000-0000000000a1', 'rf-key-a-seat3-0001',
    '{3}', 'price'), 'refund: balance');
SELECT pg_temp.expect('six months on',
  pg_temp.refund('ffffffff-0000-4000-8000-0000000000d1', 'rf-key-d-old-00001',
    '{1}', 'full'), 'refund: too old');
SELECT pg_temp.expect('the host sees their refunds',
  (SELECT count(*)::text FROM refunds), '3');
SELECT pg_temp.expect('withdrawable: settled, less refunds, never above the balance',
  app.withdrawable('bbbbbbbb-0000-4000-8000-0000000000c1')::text, '46459');
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000c2');
SELECT pg_temp.expect('a volunteer sees none',
  (SELECT count(*)::text FROM refunds), '0');

-- ---- Automatic refunds --------------------------------------------------

RESET ROLE;
SET LOCAL ROLE app_payments;
SELECT pg_temp.expect('paid with no place: refunded',
  (SELECT created || '/' || skipped FROM app.queue_auto_refunds(50)), '1/0');
SELECT pg_temp.expect('once',
  (SELECT created || '/' || skipped FROM app.queue_auto_refunds(50)), '0/0');
RESET ROLE;
SELECT pg_temp.expect('in full, none of it the organizer''s earnings',
  (SELECT amount_minor || '/' || organizer_minor || '/' || reason FROM refunds
   WHERE order_id = 'ffffffff-0000-4000-8000-0000000000c1'), '52000/50000/no_place');

UPDATE events SET status = 'published' WHERE id = 'bbbbbbbb-0000-4000-8000-0000000000c1';
UPDATE events SET status = 'cancelled' WHERE id = 'bbbbbbbb-0000-4000-8000-0000000000c1';
SET LOCAL ROLE app_payments;
SELECT pg_temp.expect('a cancelled event: what the balance can''t cover waits',
  (SELECT created || '/' || skipped FROM app.queue_auto_refunds(50)), '0/1');

-- ---- Cashfree's answers -------------------------------------------------

SELECT pg_temp.expect('four to send',
  (SELECT count(*)::text FROM app.refunds_due(50, interval '30 minutes')
   WHERE NOT sent), '4');
SELECT pg_temp.expect('app_payments reads no table',
  pg_temp.try('SELECT count(*)::text FROM refunds'), 'denied');
RESET ROLE;
CREATE TEMP TABLE r AS SELECT id, idempotency_key, amount_minor FROM refunds;
GRANT SELECT ON r TO app_payments, app_user;
SET LOCAL ROLE app_payments;

SELECT pg_temp.expect('an older attempt changes nothing',
  pg_temp.try($$SELECT app.settle_refund(
    (SELECT id FROM r WHERE idempotency_key = 'rf-key-a-seat2-0001'), 2::smallint,
    'SUCCESS', 'cf1', 50000, 'INR', NULL)$$), 'stale');
SELECT pg_temp.expect('pending at Cashfree',
  pg_temp.try($$SELECT app.settle_refund(
    (SELECT id FROM r WHERE idempotency_key = 'rf-key-a-seat2-0001'), 1::smallint,
    'PENDING', 'cf1', 50000, 'INR', 'Refund is pending')$$), 'pending');
SELECT pg_temp.expect('not another amount',
  pg_temp.try($$SELECT app.settle_refund(
    (SELECT id FROM r WHERE idempotency_key = 'rf-key-a-seat2-0001'), 1::smallint,
    'SUCCESS', 'cf1', 49999, 'INR', NULL)$$), 'refund: amount');
SELECT pg_temp.expect('succeeded',
  pg_temp.try($$SELECT app.settle_refund(
    (SELECT id FROM r WHERE idempotency_key = 'rf-key-a-seat2-0001'), 1::smallint,
    'SUCCESS', 'cf1', 50000, 'INR', NULL)$$), 'succeeded');
SELECT pg_temp.expect('once',
  pg_temp.try($$SELECT app.settle_refund(
    (SELECT id FROM r WHERE idempotency_key = 'rf-key-a-seat2-0001'), 1::smallint,
    'SUCCESS', 'cf1', 50000, 'INR', NULL)$$), 'already');
SELECT pg_temp.expect('Cashfree cancelled one',
  pg_temp.try($$SELECT app.settle_refund(
    (SELECT id FROM r WHERE idempotency_key = 'rf-key-b-whole-0001'), 1::smallint,
    'CANCELLED', 'cf2', 100000, 'INR', 'Bank declined')$$), 'failed');
RESET ROLE;

SET LOCAL ROLE app_user;
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000c2');
SELECT pg_temp.expect('a volunteer cannot retry',
  pg_temp.try($$SELECT app.retry_refund(
    (SELECT id FROM r WHERE idempotency_key = 'rf-key-b-whole-0001'))$$),
  'refund: not allowed');
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000c1');
SELECT pg_temp.expect('retried: attempt 2',
  pg_temp.try($$SELECT app.retry_refund(
    (SELECT id FROM refunds WHERE idempotency_key = 'rf-key-b-whole-0001'))$$), '2');
SELECT pg_temp.expect('only a failed one',
  pg_temp.try($$SELECT app.retry_refund(
    (SELECT id FROM refunds WHERE idempotency_key = 'rf-key-b-whole-0001'))$$),
  'refund: not failed');
RESET ROLE;
SET LOCAL ROLE app_payments;
SELECT pg_temp.expect('the first attempt''s late answer changes nothing',
  pg_temp.try($$SELECT app.settle_refund(
    (SELECT id FROM r WHERE idempotency_key = 'rf-key-b-whole-0001'), 1::smallint,
    'SUCCESS', 'cf2', 100000, 'INR', NULL)$$), 'stale');
SELECT pg_temp.expect('the second attempt succeeds',
  pg_temp.try($$SELECT app.settle_refund(
    (SELECT id FROM r WHERE idempotency_key = 'rf-key-b-whole-0001'), 2::smallint,
    'SUCCESS', 'cf3', 100000, 'INR', NULL)$$), 'succeeded');
RESET ROLE;

-- ---- The buyer's email ---------------------------------------------------

SELECT pg_temp.expect('only refunds Cashfree took are emailed about',
  (SELECT count(*) FILTER (WHERE NOT (f.status = 'succeeded'
     OR (f.status = 'pending' AND f.sent_at IS NOT NULL)))::text || ' of ' ||
     (count(*) > 0)::text
   FROM app.refund_notices_due(100) d JOIN refunds f ON f.id = d.refund_id),
  '0 of true');
SELECT pg_temp.expect('none Cashfree turned down or hasn''t had',
  (SELECT count(*)::text FROM refunds f
   WHERE (f.status = 'failed' OR f.sent_at IS NULL)
     AND f.id IN (SELECT refund_id FROM app.refund_notices_due(100))), '0');
SET LOCAL ROLE app_payments;
SELECT pg_temp.expect('a whole team''s refund names each guest',
  (SELECT array_length(guests, 1)::text || ':' || whole::text
   FROM app.refund_notices_due(100) d JOIN r ON r.id = d.refund_id
   WHERE r.idempotency_key = 'rf-key-b-whole-0001'), '2:true');
SELECT pg_temp.expect('marked once',
  (SELECT app.refund_noticed(id)::text || ',' || app.refund_noticed(id)::text
   FROM r WHERE idempotency_key = 'rf-key-b-whole-0001'), 'true,false');
SELECT pg_temp.expect('then it is no longer due',
  (SELECT count(*)::text FROM app.refund_notices_due(100) d JOIN r ON r.id = d.refund_id
   WHERE r.idempotency_key = 'rf-key-b-whole-0001'), '0');
RESET ROLE;
SET LOCAL ROLE app_user;
SELECT pg_temp.expect('guests'' addresses aren''t open to the app',
  pg_temp.try($$SELECT count(*) FROM app.refund_notices_due(100)$$),
  'denied');
RESET ROLE;

-- ---- The event-cancelled notice -----------------------------------------
-- As if the team's refund had come from cancelling: both its guests must
-- still be told, the buyer through the refund email.

UPDATE refunds SET reason = 'event_cancelled'
 WHERE idempotency_key = 'rf-key-b-whole-0001';
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000c1');
SET LOCAL ROLE app_user;
SELECT pg_temp.expect('refunded guests are still told; the buyer by the refund email',
  (SELECT string_agg(attendee_name || ':' || buyer_told::text, ',' ORDER BY attendee_name)
   FROM app.cancel_notices_due('bbbbbbbb-0000-4000-8000-0000000000c1', 100)
   WHERE registration_id IN ('eeeeeeee-0000-4000-8000-0000000000b1',
                             'eeeeeeee-0000-4000-8000-0000000000b2')),
  'Bala:true,Mira:false');
SELECT pg_temp.expect('a place cancelled for another reason isn''t',
  (SELECT count(*)::text
   FROM app.cancel_notices_due('bbbbbbbb-0000-4000-8000-0000000000c1', 100)
   WHERE registration_id = 'eeeeeeee-0000-4000-8000-0000000000a1'), '0');
UPDATE registrations SET cancel_notice_sent_at = now()
 WHERE id = 'eeeeeeee-0000-4000-8000-0000000000b2';
SELECT pg_temp.expect('told once',
  (SELECT count(*)::text
   FROM app.cancel_notices_due('bbbbbbbb-0000-4000-8000-0000000000c1', 100)
   WHERE registration_id = 'eeeeeeee-0000-4000-8000-0000000000b2'), '0');
RESET ROLE;
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000c2');
SET LOCAL ROLE app_user;
SELECT pg_temp.expect('a volunteer gets nobody''s address',
  (SELECT count(*)::text
   FROM app.cancel_notices_due('bbbbbbbb-0000-4000-8000-0000000000c1', 100)), '0');
RESET ROLE;
UPDATE refunds SET reason = 'organizer'
 WHERE idempotency_key = 'rf-key-b-whole-0001';

-- ---- The books ----------------------------------------------------------

SELECT pg_temp.expect('every order''s ledger sums to zero',
  (SELECT count(*)::text FROM (
     SELECT order_id FROM ledger_entries
     WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000c1'
     GROUP BY order_id HAVING sum(amount_minor) <> 0) x), '0');
SELECT pg_temp.expect('what is owed to guests: the refunds not yet paid',
  (SELECT sum(amount_minor)::text FROM ledger_entries
   WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000c1'
     AND account = 'refund_payable'), '-104000');
SELECT pg_temp.expect('the audit log has each step',
  (SELECT string_agg(action || ':' || n, ',' ORDER BY action) FROM (
     SELECT action, count(*) n FROM audit_log
     WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000c1'
       AND action LIKE 'refund.%' GROUP BY action) x),
  'refund.failed:1,refund.request:4,refund.retry:1,refund.succeeded:2');
SELECT pg_temp.expect('a refund can''t claim more than its order',
  pg_temp.try($$UPDATE orders SET refunded_minor = total_minor + 1
    WHERE id = 'ffffffff-0000-4000-8000-0000000000a1'$$), 'orders_refund_check');

ROLLBACK;
