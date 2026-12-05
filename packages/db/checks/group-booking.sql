-- Group booking (20261206090000_group_booking): one person books several
-- places at once, up to the ticket's limit per booking and the places left;
-- each place its own registration and code, one booking, answers once; a
-- paid group is one order for all of them, its fees ₹5 a ticket, settled
-- whole. Rolled back. (packages/db/src/*.db.test.ts race them in CI.)
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-000000000081', 'group-host@test.local', 'Host');
INSERT INTO events (id, host_user_id, slug, title, currency, time_zone,
  starts_at, ends_at, venue_name, registration_opens_at) VALUES
  ('bbbbbbbb-0000-4000-8000-000000000081', 'aaaaaaaa-0000-4000-8000-000000000081',
   'group-booking', 'Group', 'INR', 'Asia/Kolkata', now() + interval '7 days',
   now() + interval '7 days 3 hours', 'Hall', now() - interval '1 hour');
UPDATE form_fields SET required = true
 WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000081' AND kind = 'phone';
INSERT INTO ticket_types (id, event_id, name, price_minor, capacity, max_per_person, booking) VALUES
  -- Free, 4 a booking, 5 places.
  ('cccccccc-0000-4000-8000-000000000081', 'bbbbbbbb-0000-4000-8000-000000000081', 'Free', 0, 5, 4, 'group'),
  -- Free, group booking off.
  ('cccccccc-0000-4000-8000-000000000082', 'bbbbbbbb-0000-4000-8000-000000000081', 'Single', 0, NULL, NULL, 'one'),
  -- ₹500, 4 a booking.
  ('cccccccc-0000-4000-8000-000000000083', 'bbbbbbbb-0000-4000-8000-000000000081', 'Paid', 50000, 6, 4, 'group');
UPDATE events SET status = 'published' WHERE id = 'bbbbbbbb-0000-4000-8000-000000000081';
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

-- Name, email and phone answers for an email.
CREATE FUNCTION pg_temp.answers(email text) RETURNS jsonb
  LANGUAGE sql AS $$
  SELECT jsonb_agg(jsonb_build_object('field_id', f.id, 'value',
           CASE WHEN f.core = 'name' THEN to_jsonb('Ananya'::text)
                WHEN f.core = 'email' THEN to_jsonb(email)
                ELSE to_jsonb('+919876543210'::text) END,
           'other_text', NULL))
    FROM form_fields f
   WHERE f.event_id = 'bbbbbbbb-0000-4000-8000-000000000081'
     AND (f.core IN ('name', 'email') OR f.kind = 'phone') AND f.archived_at IS NULL
$$;

CREATE FUNCTION pg_temp.book(ticket text, email text, quantity int) RETURNS text
  LANGUAGE sql AS $$
  SELECT pg_temp.try(format(
    'SELECT * FROM app.register_self(%L, %L, %L, %L, %L::jsonb, false, %s, NULL)',
    'bbbbbbbb-0000-4000-8000-000000000081', ticket, 'Ananya', email,
    pg_temp.answers(email), quantity))
$$;

CREATE FUNCTION pg_temp.pay(email text, quantity int) RETURNS text
  LANGUAGE sql AS $$
  SELECT pg_temp.try(format(
    'SELECT * FROM app.begin_checkout(%L, %L, %L, %L, %L::jsonb, %s, NULL)',
    'bbbbbbbb-0000-4000-8000-000000000081', 'cccccccc-0000-4000-8000-000000000083',
    'Ananya', email, pg_temp.answers(email), quantity))
$$;

GRANT EXECUTE ON FUNCTION pg_temp.try(text), pg_temp.expect(text, text, text),
  pg_temp.answers(text), pg_temp.book(text, text, int), pg_temp.pay(text, int)
  TO app_user;
GRANT SELECT ON form_fields TO app_user;

SET LOCAL ROLE app_user;

-- Free.
SELECT pg_temp.expect('off: one only',
  pg_temp.book('cccccccc-0000-4000-8000-000000000082', 'a@test.local', 2),
  'registration: too many');
SELECT pg_temp.expect('over the limit',
  pg_temp.book('cccccccc-0000-4000-8000-000000000081', 'b@test.local', 5),
  'registration: too many');
SELECT pg_temp.expect('three of five',
  pg_temp.book('cccccccc-0000-4000-8000-000000000081', 'c@test.local', 3), 'ok');
SELECT pg_temp.expect('three more, two left',
  pg_temp.book('cccccccc-0000-4000-8000-000000000081', 'd@test.local', 3),
  'registration: only 2 left');
SELECT pg_temp.expect('the same email again',
  (SELECT string_agg(outcome, ',') FROM app.register_self(
     'bbbbbbbb-0000-4000-8000-000000000081', 'cccccccc-0000-4000-8000-000000000081',
     'Ananya', 'c@test.local', pg_temp.answers('c@test.local'), false, 1, NULL)),
  'exists,exists,exists');

-- Paid: 6 places, 4 a booking.
SELECT pg_temp.expect('a group of four held',
  pg_temp.pay('p@test.local', 4), 'ok');
SELECT pg_temp.expect('three more, two left',
  pg_temp.pay('q@test.local', 3), 'registration: only 2 left');
SELECT pg_temp.expect('fewer for the same buyer',
  pg_temp.pay('p@test.local', 3), 'ok');

RESET ROLE;

SELECT pg_temp.expect('free places: one booking, seats, answers on seat 1',
  (SELECT string_agg(format('%s:%s', r.booking_seat,
     (SELECT count(*) FROM registration_answers a WHERE a.registration_id = r.id)),
     ',' ORDER BY r.booking_seat)
     FROM registrations r
    WHERE r.attendee_email = 'c@test.local'
      AND r.event_id = 'bbbbbbbb-0000-4000-8000-000000000081'
   HAVING count(DISTINCT r.booking_id) = 1),
  '1:3,2:0,3:0');
SELECT pg_temp.expect('the first hold let go, the second for three',
  (SELECT string_agg(format('%s:%s:%s', status, quantity, total_minor), ','
     ORDER BY created_at)
     FROM orders WHERE purchaser_email = 'p@test.local'),
  'expired:4:208000,pending:3:156000');
SELECT pg_temp.expect('the fees, three times',
  (SELECT format('%s+%s+%s', organizer_share_minor, gateway_fee_minor,
     platform_fee_minor)
     FROM orders WHERE purchaser_email = 'p@test.local' AND status = 'pending'),
  '150000+3540+2460');

-- Settled: three places, the order's booking, a balanced ledger.
SELECT id AS group_order FROM orders
 WHERE purchaser_email = 'p@test.local' AND status = 'pending' \gset
GRANT EXECUTE ON FUNCTION pg_temp.expect(text, text, text) TO app_payments;
SET LOCAL ROLE app_payments;
SELECT pg_temp.expect('settled',
  (SELECT string_agg(outcome, ',') FROM app.settle_payment(
     :'group_order'::uuid, 'cf-group-check', 156000, 'INR')),
  'paid,paid,paid');
RESET ROLE;
SELECT pg_temp.expect('paid places',
  (SELECT string_agg(format('%s:%s', r.booking_seat, r.booking_id = o.id), ','
     ORDER BY r.booking_seat)
     FROM registrations r JOIN orders o ON o.registration_id IS NOT NULL
      AND o.purchaser_email = r.attendee_email AND o.status = 'paid'
    WHERE r.attendee_email = 'p@test.local'),
  '1:t,2:t,3:t');
SELECT pg_temp.expect('ledger',
  (SELECT sum(amount_minor)::text FROM ledger_entries l
     JOIN orders o ON o.id = l.order_id WHERE o.purchaser_email = 'p@test.local'),
  '0');

ROLLBACK;
