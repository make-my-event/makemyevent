-- Organization finance (20261215090000_org_finance): only the organization's
-- owner and admins read its money or withdraw it; one press makes one batch
-- of the events that are ready, whatever is pressed twice; a batch is
-- cancelled, paid or rejected whole. Rolled back.
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-0000000000a1', 'of-owner@test.local', 'Owner'),
  ('aaaaaaaa-0000-4000-8000-0000000000a2', 'of-admin@test.local', 'Admin'),
  ('aaaaaaaa-0000-4000-8000-0000000000a3', 'of-organizer@test.local', 'Organizer'),
  ('aaaaaaaa-0000-4000-8000-0000000000a4', 'of-volunteer@test.local', 'Volunteer'),
  ('aaaaaaaa-0000-4000-8000-0000000000a5', 'of-other@test.local', 'Other'),
  ('aaaaaaaa-0000-4000-8000-0000000000a6', 'of-platform@test.local', 'Platform admin');
INSERT INTO platform_admins (user_id) VALUES ('aaaaaaaa-0000-4000-8000-0000000000a6');

INSERT INTO organizations (id, owner_user_id, handle, name) VALUES
  ('dddddddd-0000-4000-8000-0000000000a1', 'aaaaaaaa-0000-4000-8000-0000000000a1',
   'of-check-org', 'Finance check');
INSERT INTO organization_members (organization_id, email, display_name, role,
  user_id, joined_at) VALUES
  ('dddddddd-0000-4000-8000-0000000000a1', 'of-admin@test.local', 'Admin', 'admin',
   'aaaaaaaa-0000-4000-8000-0000000000a2', now()),
  ('dddddddd-0000-4000-8000-0000000000a1', 'of-organizer@test.local', 'Organizer',
   'organizer', 'aaaaaaaa-0000-4000-8000-0000000000a3', now()),
  ('dddddddd-0000-4000-8000-0000000000a1', 'of-volunteer@test.local', 'Volunteer',
   'volunteer', 'aaaaaaaa-0000-4000-8000-0000000000a4', now());

-- Two events over four days ago (ready), and one still to come (not yet).
INSERT INTO events (id, host_user_id, organization_id, slug, title, currency,
  starts_at, ends_at) VALUES
  ('bbbbbbbb-0000-4000-8000-0000000000a1', 'aaaaaaaa-0000-4000-8000-0000000000a1',
   'dddddddd-0000-4000-8000-0000000000a1', 'of-check-one', 'One', 'INR',
   now() - interval '4 days 2 hours', now() - interval '4 days'),
  ('bbbbbbbb-0000-4000-8000-0000000000a2', 'aaaaaaaa-0000-4000-8000-0000000000a1',
   'dddddddd-0000-4000-8000-0000000000a1', 'of-check-two', 'Two', 'INR',
   now() - interval '5 days 2 hours', now() - interval '5 days'),
  ('bbbbbbbb-0000-4000-8000-0000000000a3', 'aaaaaaaa-0000-4000-8000-0000000000a1',
   'dddddddd-0000-4000-8000-0000000000a1', 'of-check-three', 'Three', 'INR',
   now() + interval '10 days', now() + interval '10 days 2 hours');
INSERT INTO ticket_types (id, event_id, name, price_minor) VALUES
  ('cccccccc-0000-4000-8000-0000000000a1', 'bbbbbbbb-0000-4000-8000-0000000000a1', 'Paid', 50000),
  ('cccccccc-0000-4000-8000-0000000000a2', 'bbbbbbbb-0000-4000-8000-0000000000a2', 'Paid', 30000),
  ('cccccccc-0000-4000-8000-0000000000a3', 'bbbbbbbb-0000-4000-8000-0000000000a3', 'Paid', 20000);

-- One paid order: a registration and its order, the guest paying the fee.
CREATE FUNCTION pg_temp.sale(ev text, ticket text, price bigint, n int)
  RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  reg uuid := gen_random_uuid();
BEGIN
  INSERT INTO registrations (id, event_id, ticket_type_id, attendee_name,
    attendee_email, status, source)
  VALUES (reg, ev::uuid, ticket::uuid, 'Buyer', format('of-buyer-%s@test.local', n),
    'confirmed', 'self');
  INSERT INTO orders (event_id, ticket_type_id, purchaser_name, purchaser_email,
    purchaser_phone, currency, fee_paid_by, price_minor, gateway_fee_minor,
    platform_fee_minor, total_minor, organizer_share_minor, expires_at, status,
    registration_id, paid_at, cf_payment_id, settled_at, cf_settlement_id,
    settled_minor, cashfree_charges_minor)
  VALUES (ev::uuid, ticket::uuid, 'Buyer', format('of-buyer-%s@test.local', n),
    '+919999999999', 'INR', 'guest', price, 0, 0, price, price,
    now() - interval '6 days', 'paid', reg, now() - interval '6 days',
    format('of-check-%s', n), now() - interval '5 days',
    format('of-settle-%s', n), price, 0);
END
$$;
SELECT pg_temp.sale('bbbbbbbb-0000-4000-8000-0000000000a1', 'cccccccc-0000-4000-8000-0000000000a1', 50000, 1);
SELECT pg_temp.sale('bbbbbbbb-0000-4000-8000-0000000000a2', 'cccccccc-0000-4000-8000-0000000000a2', 30000, 2);
SELECT pg_temp.sale('bbbbbbbb-0000-4000-8000-0000000000a3', 'cccccccc-0000-4000-8000-0000000000a3', 20000, 3);

CREATE FUNCTION pg_temp.expect(what text, got text, wanted text) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  IF got IS DISTINCT FROM wanted THEN
    RAISE EXCEPTION '%: got %, wanted %', what, got, wanted;
  END IF;
END
$$;

-- Runs a statement and says what refused it, or 'ok'.
CREATE FUNCTION pg_temp.try(statement text) RETURNS text
  LANGUAGE plpgsql AS $$
DECLARE
  message text;
BEGIN
  EXECUTE statement;
  RETURN 'ok';
EXCEPTION
  WHEN insufficient_privilege THEN
    GET STACKED DIAGNOSTICS message = MESSAGE_TEXT;
    RETURN CASE WHEN message LIKE 'withdraw:%' THEN message ELSE 'denied' END;
  WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS message = MESSAGE_TEXT;
    RETURN message;
END
$$;

CREATE FUNCTION pg_temp.as_person(who text, aal text DEFAULT 'aal2') RETURNS void
  LANGUAGE sql AS $$
  SELECT set_config('app.user_id', who, true), set_config('app.aal', aal, true);
$$;

CREATE FUNCTION pg_temp.press(key text) RETURNS text
  LANGUAGE sql AS $$
  SELECT pg_temp.try(format(
    $q$SELECT app.request_org_withdrawal('dddddddd-0000-4000-8000-0000000000a1', %L)$q$,
    key))
$$;

GRANT EXECUTE ON FUNCTION pg_temp.expect(text, text, text), pg_temp.try(text),
  pg_temp.as_person(text, text), pg_temp.press(text) TO app_user;

SET LOCAL ROLE app_user;

-- ---- Who reads it ---------------------------------------------------------

SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000a3');
SELECT pg_temp.expect('an organizer does not read it',
  pg_temp.try($$SELECT * FROM app.org_finance('dddddddd-0000-4000-8000-0000000000a1')$$),
  'withdraw: not allowed');
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000a4');
SELECT pg_temp.expect('a volunteer does not read it',
  pg_temp.try($$SELECT * FROM app.org_finance('dddddddd-0000-4000-8000-0000000000a1')$$),
  'withdraw: not allowed');
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000a5');
SELECT pg_temp.expect('someone else does not read it',
  pg_temp.try($$SELECT * FROM app.org_finance('dddddddd-0000-4000-8000-0000000000a1')$$),
  'withdraw: not allowed');
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000a2', 'aal1');
SELECT pg_temp.expect('not with one step',
  pg_temp.try($$SELECT * FROM app.org_finance('dddddddd-0000-4000-8000-0000000000a1')$$),
  'withdraw: not allowed');

SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000a2');
SELECT pg_temp.expect('an admin reads every event with money',
  (SELECT string_agg(slug || ' ' || sales || ' ' || share || ' ' || paid_out
            || ' ' || requested || ' ' || (opens_at <= now()), ', ' ORDER BY slug)
     FROM app.org_finance('dddddddd-0000-4000-8000-0000000000a1')),
  'of-check-one 50000 50000 0 0 true, of-check-three 20000 20000 0 0 false, of-check-two 30000 30000 0 0 true');

-- ---- Pressing Withdraw ------------------------------------------------------

SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000a3');
SELECT pg_temp.expect('an organizer cannot withdraw', pg_temp.press('organizer-key-000001'),
  'withdraw: not allowed');
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000a2');
SELECT pg_temp.expect('not without payout details', pg_temp.press('no-details-key-00001'),
  'withdraw: no details');

-- The organization's details, saved by its owner.
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000a1');
SELECT pg_temp.expect('saves payout details',
  pg_temp.try($$INSERT INTO payout_details (organization_id, method, holder_name, ifsc,
    destination_hint, destination_secret, destination_fingerprint)
    VALUES ('dddddddd-0000-4000-8000-0000000000a1', 'bank', 'Finance check',
    'HDFC0001234', '••••6789', 'ciphertext',
    'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB')$$), 'ok');
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000a2');
SELECT pg_temp.expect('not without billing details', pg_temp.press('no-billing-key-00001'),
  'withdraw: no billing');
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000a1');
SELECT pg_temp.expect('saves billing details',
  pg_temp.try($$INSERT INTO billing_details (organization_id, legal_name, address_line1,
    city, state_code, postcode, pan_hint, pan_secret, billing_email)
    VALUES ('dddddddd-0000-4000-8000-0000000000a1', 'Finance check', '1 Road',
    'Kochi', '32', '682016', '••••234F', 'pan-ciphertext', 'b@test.local')$$), 'ok');

SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000a2');
SELECT pg_temp.expect('a refused press leaves no batch',
  (SELECT count(*)::text FROM withdrawal_batches
     WHERE organization_id = 'dddddddd-0000-4000-8000-0000000000a1'), '0');
SELECT pg_temp.expect('the admin withdraws', pg_temp.press('first-press-key-0001'), 'ok');
SELECT pg_temp.expect('only the ready events, in one batch, to the saved account',
  (SELECT string_agg(e.slug || ' ' || w.amount_minor || ' ' || w.new_destination,
            ', ' ORDER BY e.slug) || ' / ' || count(DISTINCT w.batch_id)
     FROM withdrawals w JOIN events e ON e.id = w.event_id
     WHERE e.organization_id = 'dddddddd-0000-4000-8000-0000000000a1'),
  'of-check-one 50000 false, of-check-two 30000 false / 1');
SELECT pg_temp.expect('the same key is the same press', pg_temp.press('first-press-key-0001'), 'ok');
SELECT pg_temp.expect('still two requests',
  (SELECT count(*)::text FROM withdrawals w JOIN events e ON e.id = w.event_id
     WHERE e.organization_id = 'dddddddd-0000-4000-8000-0000000000a1'), '2');
SELECT pg_temp.expect('a second press finds them waiting', pg_temp.press('second-press-key-001'),
  'withdraw: open');
SELECT pg_temp.expect('the page shows what is waiting',
  (SELECT sum(requested)::text FROM app.org_finance('dddddddd-0000-4000-8000-0000000000a1')),
  '80000');
SELECT pg_temp.expect('the event page cannot ask again',
  pg_temp.try($$SELECT app.request_withdrawal('bbbbbbbb-0000-4000-8000-0000000000a1',
    'event-page-key-00001', true, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL)$$),
  'withdraw: open');

-- ---- Cancelling -----------------------------------------------------------

SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000a3');
SELECT pg_temp.expect('an organizer cannot cancel the batch',
  pg_temp.try($$SELECT app.cancel_withdrawal_batch(
    (SELECT id FROM withdrawal_batches WHERE idempotency_key = 'first-press-key-0001'))$$),
  'withdraw: not allowed');
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000a1');
SELECT pg_temp.expect('the owner cancels it',
  pg_temp.try($$SELECT app.cancel_withdrawal_batch(
    (SELECT id FROM withdrawal_batches WHERE idempotency_key = 'first-press-key-0001'))$$),
  'ok');
SELECT pg_temp.expect('every request in it is cancelled',
  (SELECT string_agg(DISTINCT status, ',') FROM withdrawals
     WHERE batch_id = (SELECT id FROM withdrawal_batches
                        WHERE idempotency_key = 'first-press-key-0001')),
  'cancelled');
SELECT pg_temp.expect('not twice',
  pg_temp.try($$SELECT app.cancel_withdrawal_batch(
    (SELECT id FROM withdrawal_batches WHERE idempotency_key = 'first-press-key-0001'))$$),
  'withdraw: decided');

-- ---- Paying ---------------------------------------------------------------

SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000a2');
SELECT pg_temp.expect('pressed again', pg_temp.press('third-press-0000000001'), 'ok');
SELECT pg_temp.expect('the owner cannot pay',
  pg_temp.try($$SELECT app.pay_withdrawal_batch(
    (SELECT id FROM withdrawal_batches WHERE idempotency_key = 'third-press-0000000001'),
    'UTR123456')$$),
  'withdraw: not allowed');

-- One request held: the batch is paid whole or not at all.
RESET ROLE;
UPDATE withdrawals SET new_destination = true, held_until = now() + interval '1 day'
 WHERE batch_id = (SELECT id FROM withdrawal_batches WHERE idempotency_key = 'third-press-0000000001')
   AND event_id = 'bbbbbbbb-0000-4000-8000-0000000000a2';
SET LOCAL ROLE app_user;
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000a6');
SELECT pg_temp.expect('held: nothing is paid',
  pg_temp.try($$SELECT app.pay_withdrawal_batch(
    (SELECT id FROM withdrawal_batches WHERE idempotency_key = 'third-press-0000000001'),
    'UTR123456')$$),
  'withdraw: held');
SELECT pg_temp.expect('both still waiting',
  (SELECT string_agg(DISTINCT status, ',') FROM withdrawals
     WHERE batch_id = (SELECT id FROM withdrawal_batches
                        WHERE idempotency_key = 'third-press-0000000001')),
  'requested');
RESET ROLE;
UPDATE withdrawals SET new_destination = false, held_until = NULL
 WHERE batch_id = (SELECT id FROM withdrawal_batches WHERE idempotency_key = 'third-press-0000000001');
SET LOCAL ROLE app_user;
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000a6');
SELECT pg_temp.expect('the platform admin pays the batch',
  pg_temp.try($$SELECT app.pay_withdrawal_batch(
    (SELECT id FROM withdrawal_batches WHERE idempotency_key = 'third-press-0000000001'),
    'utr123456')$$),
  'ok');
SELECT pg_temp.expect('both paid, one reference',
  (SELECT string_agg(DISTINCT status || ' ' || utr, ',') FROM withdrawals
     WHERE batch_id = (SELECT id FROM withdrawal_batches
                        WHERE idempotency_key = 'third-press-0000000001')),
  'paid UTR123456');
SELECT pg_temp.expect('not paid twice',
  pg_temp.try($$SELECT app.pay_withdrawal_batch(
    (SELECT id FROM withdrawal_batches WHERE idempotency_key = 'third-press-0000000001'),
    'UTR123456')$$),
  'withdraw: decided');
SELECT pg_temp.expect('the batch lists everyone to tell',
  (SELECT array_length(app.batch_recipients(
     (SELECT id FROM withdrawal_batches WHERE idempotency_key = 'third-press-0000000001')), 1)::text),
  '2');
RESET ROLE;
SELECT pg_temp.expect('the ledger has both payouts',
  (SELECT sum(amount_minor)::text FROM ledger_entries
     WHERE account = 'payout_sent'
       AND withdrawal_id IN (SELECT id FROM withdrawals WHERE batch_id =
         (SELECT id FROM withdrawal_batches WHERE idempotency_key = 'third-press-0000000001'))),
  '-80000');
SET LOCAL ROLE app_user;

SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000a2');
SELECT pg_temp.expect('paid out shows, nothing left to withdraw',
  (SELECT sum(paid_out) || ' ' || sum(share - paid_out - requested)
     FROM app.org_finance('dddddddd-0000-4000-8000-0000000000a1')
     WHERE opens_at <= now()),
  '80000 0');
SELECT pg_temp.expect('nothing to withdraw', pg_temp.press('fourth-press-key-001'),
  'withdraw: nothing');

-- ---- Rejecting ------------------------------------------------------------

RESET ROLE;
SELECT pg_temp.sale('bbbbbbbb-0000-4000-8000-0000000000a1', 'cccccccc-0000-4000-8000-0000000000a1', 50000, 4);
SELECT pg_temp.sale('bbbbbbbb-0000-4000-8000-0000000000a2', 'cccccccc-0000-4000-8000-0000000000a2', 30000, 5);
SET LOCAL ROLE app_user;
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000a2');
SELECT pg_temp.expect('pressed once more', pg_temp.press('fifth-press-0000000001'), 'ok');
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000a6');
SELECT pg_temp.expect('the platform admin rejects it',
  pg_temp.try($$SELECT app.reject_withdrawal_batch(
    (SELECT id FROM withdrawal_batches WHERE idempotency_key = 'fifth-press-0000000001'),
    'Name on the account does not match')$$),
  'ok');
SELECT pg_temp.expect('every request in it is rejected',
  (SELECT string_agg(DISTINCT status, ',') || ' ' || count(*) FROM withdrawals
     WHERE batch_id = (SELECT id FROM withdrawal_batches
                        WHERE idempotency_key = 'fifth-press-0000000001')),
  'rejected 2');

-- Batches are written only through the functions.
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000a1');
SELECT pg_temp.expect('not written directly',
  pg_temp.try($$INSERT INTO withdrawal_batches (organization_id, idempotency_key)
    VALUES ('dddddddd-0000-4000-8000-0000000000a1', 'direct-insert-key-01')$$),
  'denied');
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000a5');
SELECT pg_temp.expect('others see no batches',
  (SELECT count(*)::text FROM withdrawal_batches
     WHERE organization_id = 'dddddddd-0000-4000-8000-0000000000a1'), '0');

-- The admin page's decided list: the platform admin only, draft events'
-- titles included.
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000a1');
SELECT pg_temp.expect('an owner does not read the admin list',
  pg_temp.try($$SELECT * FROM app.admin_decided_withdrawals(50)$$),
  'withdraw: not allowed');
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-0000000000a6');
SELECT pg_temp.expect('the platform admin reads decided ones with their titles',
  (SELECT (count(*) FILTER (WHERE event_title IS NULL))::text || ' '
          || (count(*) > 0)::text
     FROM app.admin_decided_withdrawals(1000)),
  '0 true');

ROLLBACK;
