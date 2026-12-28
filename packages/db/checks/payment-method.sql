-- Payment method (20270108090000_payment_method): only the payments role
-- notes how an order was paid, only for that order's own successful
-- payment, only a known method, and only once. Rolled back.
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-0000000000d1', 'pm-host@test.local', 'Host');
INSERT INTO events (id, host_user_id, slug, title, currency) VALUES
  ('bbbbbbbb-0000-4000-8000-0000000000d1', 'aaaaaaaa-0000-4000-8000-0000000000d1',
   'pm-check', 'Payment method', 'INR');
INSERT INTO ticket_types (id, event_id, name, price_minor) VALUES
  ('cccccccc-0000-4000-8000-0000000000d1', 'bbbbbbbb-0000-4000-8000-0000000000d1',
   'Paid', 50000);

-- One paid order and one still being paid.
INSERT INTO orders (id, event_id, ticket_type_id, purchaser_name, purchaser_email,
  purchaser_phone, currency, fee_paid_by, price_minor, gateway_fee_minor,
  platform_fee_minor, total_minor, organizer_share_minor, expires_at, status,
  paid_at, cf_payment_id) VALUES
  ('ffffffff-0000-4000-8000-0000000000d1', 'bbbbbbbb-0000-4000-8000-0000000000d1',
   'cccccccc-0000-4000-8000-0000000000d1', 'Buyer', 'pm-buyer@test.local',
   '+919999999999', 'INR', 'guest', 50000, 1180, 820, 52000, 50000,
   now(), 'paid_no_place', now(), 'pm-pay-1'),
  ('ffffffff-0000-4000-8000-0000000000d2', 'bbbbbbbb-0000-4000-8000-0000000000d1',
   'cccccccc-0000-4000-8000-0000000000d1', 'Waiting', 'pm-wait@test.local',
   '+919999999998', 'INR', 'guest', 50000, 1180, 820, 52000, 50000,
   now() + interval '1 hour', 'pending', NULL, NULL);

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
  WHEN insufficient_privilege THEN
    RETURN 'denied';
  WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS message = MESSAGE_TEXT;
    RETURN message;
END
$$;
GRANT EXECUTE ON FUNCTION pg_temp.expect(text, text, text), pg_temp.try(text)
  TO app_payments, app_user;

CREATE FUNCTION pg_temp.method(o uuid) RETURNS text
  LANGUAGE sql AS $$ SELECT coalesce(payment_method, 'none') FROM orders WHERE id = o $$;

-- The host can't note it.
SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-0000000000d1', true),
       set_config('app.aal', 'aal2', true);
SET LOCAL ROLE app_user;
SELECT pg_temp.expect('the host cannot note a method',
  pg_temp.try($$SELECT app.note_payment_method(
    'ffffffff-0000-4000-8000-0000000000d1', 'pm-pay-1', 'upi')$$), 'denied');
SELECT pg_temp.expect('the host cannot write the column',
  pg_temp.try($$UPDATE orders SET payment_method = 'upi'
    WHERE id = 'ffffffff-0000-4000-8000-0000000000d1'$$), 'denied');
RESET ROLE;

SET LOCAL ROLE app_payments;
SELECT pg_temp.expect('an unknown method is refused',
  pg_temp.try($$SELECT app.note_payment_method(
    'ffffffff-0000-4000-8000-0000000000d1', 'pm-pay-1', 'crypto')$$),
  'bad payment method');
SELECT pg_temp.try($$SELECT app.note_payment_method(
  'ffffffff-0000-4000-8000-0000000000d1', 'another-payment', 'upi')$$);
SELECT pg_temp.try($$SELECT app.note_payment_method(
  'ffffffff-0000-4000-8000-0000000000d2', 'pm-pay-2', 'upi')$$);
SELECT pg_temp.try($$SELECT app.note_payment_method(
  'ffffffff-0000-4000-8000-0000000000d1', 'pm-pay-1', 'card')$$);
SELECT pg_temp.try($$SELECT app.note_payment_method(
  'ffffffff-0000-4000-8000-0000000000d1', 'pm-pay-1', 'upi')$$);
RESET ROLE;

SELECT pg_temp.expect('another payment''s id changes nothing, and the first note stays',
  pg_temp.method('ffffffff-0000-4000-8000-0000000000d1'), 'card');
SELECT pg_temp.expect('an unpaid order gets no method',
  pg_temp.method('ffffffff-0000-4000-8000-0000000000d2'), 'none');

ROLLBACK;
