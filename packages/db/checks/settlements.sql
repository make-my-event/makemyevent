-- Settlements (20261220090000_settlements): only the payments role records
-- that Cashfree paid an order out; each order is settled once, by one
-- settlement; the ledger stays balanced; and only settled money can be
-- withdrawn. Rolled back.
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-0000000000b1', 'st-host@test.local', 'Host');

INSERT INTO events (id, host_user_id, slug, title, currency, starts_at, ends_at) VALUES
  ('bbbbbbbb-0000-4000-8000-0000000000b1', 'aaaaaaaa-0000-4000-8000-0000000000b1',
   'st-check', 'Settlements', 'INR', now() - interval '4 days 2 hours',
   now() - interval '4 days');
UPDATE form_fields SET required = true
 WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000b1' AND kind = 'phone';
INSERT INTO ticket_types (id, event_id, name, price_minor) VALUES
  ('cccccccc-0000-4000-8000-0000000000b1', 'bbbbbbbb-0000-4000-8000-0000000000b1',
   'Paid', 50000);
INSERT INTO registrations (id, event_id, ticket_type_id, attendee_name,
  attendee_email, status, source) VALUES
  ('eeeeeeee-0000-4000-8000-0000000000b1', 'bbbbbbbb-0000-4000-8000-0000000000b1',
   'cccccccc-0000-4000-8000-0000000000b1', 'Buyer', 'st-buyer@test.local',
   'confirmed', 'self');

-- Three orders of ₹520 (₹500 plus the fee): paid with a place, paid with
-- no place, and one still being paid.
INSERT INTO orders (id, event_id, ticket_type_id, purchaser_name, purchaser_email,
  purchaser_phone, currency, fee_paid_by, price_minor, gateway_fee_minor,
  platform_fee_minor, total_minor, organizer_share_minor, expires_at, status,
  registration_id, paid_at, cf_payment_id) VALUES
  ('ffffffff-0000-4000-8000-0000000000b1', 'bbbbbbbb-0000-4000-8000-0000000000b1',
   'cccccccc-0000-4000-8000-0000000000b1', 'Buyer', 'st-buyer@test.local',
   '+919999999999', 'INR', 'guest', 50000, 1180, 820, 52000, 50000,
   now() - interval '5 days', 'paid', 'eeeeeeee-0000-4000-8000-0000000000b1',
   now() - interval '5 days', 'st-pay-1'),
  ('ffffffff-0000-4000-8000-0000000000b2', 'bbbbbbbb-0000-4000-8000-0000000000b1',
   'cccccccc-0000-4000-8000-0000000000b1', 'Late', 'st-late@test.local',
   '+919999999998', 'INR', 'guest', 50000, 1180, 820, 52000, 50000,
   now() - interval '5 days', 'paid_no_place', NULL,
   now() - interval '5 days', 'st-pay-2'),
  ('ffffffff-0000-4000-8000-0000000000b3', 'bbbbbbbb-0000-4000-8000-0000000000b1',
   'cccccccc-0000-4000-8000-0000000000b1', 'Paying', 'st-paying@test.local',
   '+919999999997', 'INR', 'guest', 50000, 1180, 820, 52000, 50000,
   now() + interval '10 minutes', 'pending', NULL, NULL, NULL);

-- What settling each paid order wrote (app.settle_payment).
INSERT INTO ledger_entries (order_id, event_id, account, amount_minor, currency)
SELECT o.id, o.event_id, a.account, a.amount, 'INR'
  FROM orders o,
       LATERAL (VALUES ('cashfree_receivable', o.total_minor),
                       ('gateway_fee', -o.gateway_fee_minor),
                       ('platform_fee', -o.platform_fee_minor),
                       ('organizer_payable', -o.organizer_share_minor)) a(account, amount)
 WHERE o.id IN ('ffffffff-0000-4000-8000-0000000000b1',
                'ffffffff-0000-4000-8000-0000000000b2');

CREATE FUNCTION pg_temp.expect(what text, got text, wanted text) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  IF got IS DISTINCT FROM wanted THEN
    RAISE EXCEPTION '%: got %, wanted %', what, got, wanted;
  END IF;
END
$$;

-- A statement's outcome: its answer, 'denied', or the settlement refusal.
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
    RETURN 'denied';
  WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS message = MESSAGE_TEXT;
    IF message LIKE 'settlement:%' THEN
      RETURN message;
    END IF;
    RAISE;
END
$$;
GRANT EXECUTE ON FUNCTION pg_temp.expect(text, text, text), pg_temp.try(text)
  TO app_payments, app_user;

-- Nothing settled yet: nothing can be withdrawn.
SELECT pg_temp.expect('nothing settled, nothing withdrawable',
  app.withdrawable('bbbbbbbb-0000-4000-8000-0000000000b1')::text, '0');

-- Anyone else is refused: a signed-in person can't record a settlement.
SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-0000000000b1', true),
       set_config('app.aal', 'aal2', true);
SET LOCAL ROLE app_user;
SELECT pg_temp.expect('the host cannot record a settlement',
  pg_temp.try($$SELECT app.record_settlement('ffffffff-0000-4000-8000-0000000000b1',
    'st-set-1', 'UTR1', 52000, 'INR', 50836, now())$$), 'denied');
SELECT pg_temp.expect('the host cannot list unsettled orders',
  pg_temp.try($$SELECT count(*)::text FROM app.unsettled_orders(10, interval '0')$$),
  'denied');
RESET ROLE;

SET LOCAL ROLE app_payments;
-- The payments role still reads no table.
SELECT pg_temp.expect('payments role reads no orders',
  pg_temp.try($$SELECT count(*)::text FROM orders$$), 'denied');
-- The two paid orders wait, oldest first; the pending one doesn't, nor do
-- orders paid within the age asked.
SELECT pg_temp.expect('unsettled orders',
  (SELECT string_agg(order_id::text, ',' ORDER BY paid_at, order_id)
     FROM app.unsettled_orders(500, interval '0')
    WHERE order_id::text LIKE 'ffffffff-0000-4000-8000-0000000000b%'),
  'ffffffff-0000-4000-8000-0000000000b1,ffffffff-0000-4000-8000-0000000000b2');
SELECT pg_temp.expect('too recent to ask about',
  (SELECT count(*)::text FROM app.unsettled_orders(500, interval '6 days')
    WHERE order_id::text LIKE 'ffffffff-0000-4000-8000-0000000000b%'), '0');

-- Refusals.
SELECT pg_temp.expect('not paid',
  pg_temp.try($$SELECT app.record_settlement('ffffffff-0000-4000-8000-0000000000b3',
    'st-set-3', NULL, 52000, 'INR', 50000, now())$$), 'settlement: not paid');
SELECT pg_temp.expect('more than the order',
  pg_temp.try($$SELECT app.record_settlement('ffffffff-0000-4000-8000-0000000000b1',
    'st-set-1', 'UTR1', 52000, 'INR', 52001, now())$$), 'settlement: amount');
SELECT pg_temp.expect('another payment''s amount',
  pg_temp.try($$SELECT app.record_settlement('ffffffff-0000-4000-8000-0000000000b1',
    'st-set-1', 'UTR1', 51000, 'INR', 50000, now())$$), 'settlement: payment');
SELECT pg_temp.expect('another currency',
  pg_temp.try($$SELECT app.record_settlement('ffffffff-0000-4000-8000-0000000000b1',
    'st-set-1', 'UTR1', 52000, 'USD', 50836, now())$$), 'settlement: payment');
SELECT pg_temp.expect('a bad settlement id',
  pg_temp.try($$SELECT app.record_settlement('ffffffff-0000-4000-8000-0000000000b1',
    'st set; 1', 'UTR1', 52000, 'INR', 50836, now())$$), 'settlement: bad id');
SELECT pg_temp.expect('no such order',
  pg_temp.try($$SELECT app.record_settlement('ffffffff-0000-4000-8000-0000000000bf',
    'st-set-9', NULL, 52000, 'INR', 1, now())$$), 'settlement: no order');

-- Settled once; the same settlement again is a no-op; another one is refused.
SELECT pg_temp.expect('settled',
  pg_temp.try($$SELECT app.record_settlement('ffffffff-0000-4000-8000-0000000000b1',
    'st-set-1', 'UTR1', 52000, 'INR', 50836, now())$$), 'settled');
SELECT pg_temp.expect('already',
  pg_temp.try($$SELECT app.record_settlement('ffffffff-0000-4000-8000-0000000000b1',
    'st-set-1', 'UTR1', 52000, 'INR', 50836, now())$$), 'already');
SELECT pg_temp.expect('settled differently',
  pg_temp.try($$SELECT app.record_settlement('ffffffff-0000-4000-8000-0000000000b1',
    'st-set-2', 'UTR2', 52000, 'INR', 50836, now())$$), 'settlement: settled differently');
-- The order paid with no place settles too: that money is the guest's.
SELECT pg_temp.expect('no place settles',
  pg_temp.try($$SELECT app.record_settlement('ffffffff-0000-4000-8000-0000000000b2',
    'st-set-2', 'UTR2', 52000, 'INR', 50836, now())$$), 'settled');
RESET ROLE;

SELECT pg_temp.expect('what Cashfree kept',
  (SELECT settled_minor || '+' || cashfree_charges_minor FROM orders
    WHERE id = 'ffffffff-0000-4000-8000-0000000000b1'), '50836+1164');
SELECT pg_temp.expect('each order''s ledger balances',
  (SELECT string_agg(s::text, ',' ORDER BY order_id) FROM (
     SELECT order_id, sum(amount_minor) AS s FROM ledger_entries
      WHERE order_id IN ('ffffffff-0000-4000-8000-0000000000b1',
                         'ffffffff-0000-4000-8000-0000000000b2')
      GROUP BY order_id) t), '0,0');
SELECT pg_temp.expect('the receivable is cleared',
  (SELECT sum(amount_minor)::text FROM ledger_entries
    WHERE order_id = 'ffffffff-0000-4000-8000-0000000000b1'
      AND account = 'cashfree_receivable'), '0');
SELECT pg_temp.expect('settled is audited',
  (SELECT count(*)::text FROM audit_log WHERE action = 'order.settled'
    AND target_id = 'ffffffff-0000-4000-8000-0000000000b1'), '1');

-- Only the settled order with a place counts towards what can be withdrawn.
SELECT pg_temp.expect('settled share is withdrawable',
  app.withdrawable('bbbbbbbb-0000-4000-8000-0000000000b1')::text, '50000');

-- The table itself refuses a settlement that doesn't add up.
DO $$
BEGIN
  UPDATE orders SET cashfree_charges_minor = 1
   WHERE id = 'ffffffff-0000-4000-8000-0000000000b1';
  RAISE EXCEPTION 'expected the settlement check to refuse';
EXCEPTION WHEN check_violation THEN
  NULL;
END
$$;

ROLLBACK;
