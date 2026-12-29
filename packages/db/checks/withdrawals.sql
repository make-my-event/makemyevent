-- Withdrawals (20261214090000_withdrawals): payout details are their
-- workspace's managers' alone; a request follows every rule, whatever the
-- app sends; only a platform admin pays one, and paying writes the ledger.
-- Rolled back.
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-000000000091', 'wd-host@test.local', 'Host'),
  ('aaaaaaaa-0000-4000-8000-000000000092', 'wd-volunteer@test.local', 'Volunteer'),
  ('aaaaaaaa-0000-4000-8000-000000000093', 'wd-admin@test.local', 'Platform admin'),
  ('aaaaaaaa-0000-4000-8000-000000000094', 'wd-other@test.local', 'Other');
INSERT INTO platform_admins (user_id) VALUES ('aaaaaaaa-0000-4000-8000-000000000093');

-- An event that ended four days ago, with one paid order of ₹500.
INSERT INTO events (id, host_user_id, slug, title, currency, starts_at, ends_at) VALUES
  ('bbbbbbbb-0000-4000-8000-000000000091', 'aaaaaaaa-0000-4000-8000-000000000091',
   'wd-check', 'Withdrawals', 'INR', now() - interval '4 days 2 hours',
   now() - interval '4 days');
INSERT INTO event_members (event_id, email, display_name, role, user_id, joined_at) VALUES
  ('bbbbbbbb-0000-4000-8000-000000000091', 'wd-volunteer@test.local', 'Volunteer',
   'volunteer', 'aaaaaaaa-0000-4000-8000-000000000092', now());
UPDATE form_fields SET required = true
 WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000091' AND kind = 'phone';
INSERT INTO ticket_types (id, event_id, name, price_minor) VALUES
  ('cccccccc-0000-4000-8000-000000000091', 'bbbbbbbb-0000-4000-8000-000000000091',
   'Paid', 50000);
INSERT INTO registrations (id, event_id, ticket_type_id, attendee_name,
  attendee_email, status, source) VALUES
  ('eeeeeeee-0000-4000-8000-000000000091', 'bbbbbbbb-0000-4000-8000-000000000091',
   'cccccccc-0000-4000-8000-000000000091', 'Buyer', 'wd-buyer@test.local',
   'confirmed', 'self');
INSERT INTO orders (event_id, ticket_type_id, purchaser_name, purchaser_email,
  purchaser_phone, currency, fee_paid_by, price_minor, gateway_fee_minor,
  platform_fee_minor, total_minor, organizer_share_minor, expires_at, status,
  registration_id, paid_at, cf_payment_id, settled_at, cf_settlement_id,
  settled_minor, cashfree_charges_minor) VALUES
  ('bbbbbbbb-0000-4000-8000-000000000091', 'cccccccc-0000-4000-8000-000000000091',
   'Buyer', 'wd-buyer@test.local', '+919999999999', 'INR', 'guest', 50000, 1180,
   820, 52000, 50000, now() - interval '5 days', 'paid',
   'eeeeeeee-0000-4000-8000-000000000091', now() - interval '5 days', 'wd-check-1',
   now() - interval '4 days', 'wd-settle-1', 50836, 1164);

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

-- A request with a destination of its own: a bank account.
CREATE FUNCTION pg_temp.request(key text, fingerprint text DEFAULT
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA') RETURNS text
  LANGUAGE sql AS $$
  SELECT pg_temp.try(format(
    $q$SELECT app.request_withdrawal('bbbbbbbb-0000-4000-8000-000000000091',
      %L, false, 'bank', 'Host', 'HDFC0001234', '••••6789', 'ciphertext', %L,
      '••••234F', 'pan-ciphertext')$q$, key, fingerprint))
$$;

GRANT EXECUTE ON FUNCTION pg_temp.expect(text, text, text), pg_temp.try(text),
  pg_temp.as_person(text, text), pg_temp.request(text, text) TO app_user;

SET LOCAL ROLE app_user;

-- ---- Payout details ---------------------------------------------------

SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-000000000091');
SELECT pg_temp.expect('saves their own',
  pg_temp.try($$INSERT INTO payout_details (user_id, method, holder_name, ifsc,
    destination_hint, destination_secret, destination_fingerprint)
    VALUES ('aaaaaaaa-0000-4000-8000-000000000091', 'bank', 'Host',
    'HDFC0001234', '••••6789', 'ciphertext',
    'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB')$$), 'ok');
SELECT pg_temp.expect('not for someone else',
  pg_temp.try($$INSERT INTO payout_details (user_id, method, holder_name,
    destination_hint, destination_secret, destination_fingerprint)
    VALUES ('aaaaaaaa-0000-4000-8000-000000000094', 'upi', 'X',
    '••••@upi', 'c', 'CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC')$$),
  'denied');
SELECT pg_temp.expect('a bank account needs an IFSC',
  pg_temp.try($$UPDATE payout_details SET ifsc = NULL
    WHERE user_id = 'aaaaaaaa-0000-4000-8000-000000000091'$$),
  'payout_details_ifsc');
SELECT pg_temp.expect('secrets are not read back',
  pg_temp.try($$SELECT destination_secret FROM payout_details$$), 'denied');
RESET ROLE;
SELECT pg_temp.expect('the change is in the audit log',
  (SELECT count(*)::text FROM audit_log WHERE action = 'payout_details.add'
     AND details->>'user_id' = 'aaaaaaaa-0000-4000-8000-000000000091'), '1');
SET LOCAL ROLE app_user;

SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-000000000094');
SELECT pg_temp.expect('others do not see them',
  (SELECT count(*)::text FROM payout_details), '0');

-- ---- Requests -----------------------------------------------------------

SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-000000000092');
SELECT pg_temp.expect('a volunteer cannot', pg_temp.request('volunteer-key-000001'),
  'withdraw: not allowed');
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-000000000091', 'aal1');
SELECT pg_temp.expect('not with one step', pg_temp.request('one-step-key-0000001'),
  'withdraw: not allowed');

SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-000000000091');
SELECT pg_temp.expect('not without billing details',
  pg_temp.request('no-billing-key-00001'), 'withdraw: no billing');

-- ---- Billing details ----------------------------------------------------

SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-000000000094');
SELECT pg_temp.expect('billing: not for someone else',
  pg_temp.try($$INSERT INTO billing_details (user_id, legal_name, address_line1,
    city, state_code, postcode, pan_hint, pan_secret, billing_email)
    VALUES ('aaaaaaaa-0000-4000-8000-000000000091', 'X', '1 Road', 'Kochi',
    '32', '682016', '••••', 'p', 'x@test.local')$$), 'denied');
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-000000000091');
SELECT pg_temp.expect('a GSTIN is for its state',
  pg_temp.try($$INSERT INTO billing_details (user_id, legal_name, address_line1,
    city, state_code, postcode, gstin, pan_hint, pan_secret, billing_email)
    VALUES ('aaaaaaaa-0000-4000-8000-000000000091', 'Host', '1 Road', 'Kochi',
    '32', '682016', '29ABCDE1234F1Z5', '••••234F', 'p', 'b@test.local')$$),
  'billing_details_gstin');
SELECT pg_temp.expect('a PIN code has six digits',
  pg_temp.try($$INSERT INTO billing_details (user_id, legal_name, address_line1,
    city, state_code, postcode, pan_hint, pan_secret, billing_email)
    VALUES ('aaaaaaaa-0000-4000-8000-000000000091', 'Host', '1 Road', 'Kochi',
    '32', '012345', '••••234F', 'p', 'b@test.local')$$),
  'billing_details_postcode');
SELECT pg_temp.expect('saves their own billing',
  pg_temp.try($$INSERT INTO billing_details (user_id, legal_name, address_line1,
    city, state_code, postcode, gstin, pan_hint, pan_secret, billing_email)
    VALUES ('aaaaaaaa-0000-4000-8000-000000000091', 'Host', '1 Road', 'Kochi',
    '32', '682016', '32ABCDE1234F1Z5', '••••234F', 'pan-ciphertext',
    'b@test.local')$$), 'ok');
SELECT pg_temp.expect('the PAN is not read back',
  pg_temp.try($$SELECT pan_secret FROM billing_details$$), 'denied');
SELECT pg_temp.expect('the host sees the billing hint',
  (SELECT source || ' ' || legal_name || ' ' || pan_hint
     FROM app.event_billing_hint('bbbbbbbb-0000-4000-8000-000000000091')),
  'host Host ••••234F');
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-000000000092');
SELECT pg_temp.expect('a volunteer sees no billing hint',
  (SELECT count(*)::text
     FROM app.event_billing_hint('bbbbbbbb-0000-4000-8000-000000000091')), '0');
RESET ROLE;
SELECT pg_temp.expect('billing changes are in the audit log',
  (SELECT count(*)::text FROM audit_log WHERE action = 'billing_details.add'
     AND details->>'user_id' = 'aaaaaaaa-0000-4000-8000-000000000091'), '1');
SET LOCAL ROLE app_user;

SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-000000000091');
-- To a new account: held for 72 hours.
SELECT pg_temp.expect('requests', pg_temp.request('first-key-000000001'), 'ok');
SELECT pg_temp.expect('the whole balance, held',
  (SELECT amount_minor || ' ' || new_destination || ' ' ||
          (held_until > now() + interval '71 hours')
     FROM withdrawals WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000091'),
  '50000 true true');
SELECT pg_temp.expect('the same key is the same request',
  pg_temp.request('first-key-000000001'), 'ok');
SELECT pg_temp.expect('one open request',
  pg_temp.request('second-key-00000001'), 'withdraw: open');
SELECT pg_temp.expect('still one row',
  (SELECT count(*)::text FROM withdrawals
     WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000091'), '1');
SELECT pg_temp.expect('not written directly',
  pg_temp.try($$UPDATE withdrawals SET status = 'paid'$$), 'denied');

-- Only a platform admin pays, and not while held.
SELECT pg_temp.expect('the host cannot pay',
  pg_temp.try($$SELECT app.pay_withdrawal(
    (SELECT id FROM withdrawals WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000091' LIMIT 1), 'UTR123456')$$), 'withdraw: not allowed');
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-000000000093');
SELECT pg_temp.expect('the admin sees it',
  (SELECT count(*)::text FROM withdrawals
     WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000091'), '1');
SELECT pg_temp.expect('not while held',
  pg_temp.try($$SELECT app.pay_withdrawal(
    (SELECT id FROM withdrawals WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000091' LIMIT 1), 'UTR123456')$$), 'withdraw: held');

-- The host cancels it, and asks again to the saved account: no hold.
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-000000000091');
SELECT pg_temp.expect('cancels',
  pg_temp.try($$SELECT app.cancel_withdrawal((SELECT id FROM withdrawals WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000091' LIMIT 1))$$),
  'ok');
SELECT pg_temp.expect('to the saved account',
  pg_temp.try($$SELECT app.request_withdrawal('bbbbbbbb-0000-4000-8000-000000000091',
    'saved-key-000000001', true, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL)$$),
  'ok');
SELECT pg_temp.expect('not held',
  (SELECT new_destination::text FROM withdrawals WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000091' AND status = 'requested'), 'false');

SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-000000000093');
SELECT pg_temp.expect('the admin reveals it',
  (SELECT destination_secret FROM app.reveal_withdrawal(
     (SELECT id FROM withdrawals WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000091' AND status = 'requested'))), 'ciphertext');
SELECT pg_temp.expect('a UTR has a shape',
  pg_temp.try($$SELECT app.pay_withdrawal(
    (SELECT id FROM withdrawals WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000091' AND status = 'requested'), 'x')$$),
  'withdrawals_paid');
SELECT pg_temp.expect('pays',
  pg_temp.try($$SELECT app.pay_withdrawal(
    (SELECT id FROM withdrawals WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000091' AND status = 'requested'), 'utr123456789')$$), 'ok');
SELECT pg_temp.expect('paid twice is refused',
  pg_temp.try($$SELECT app.pay_withdrawal(
    (SELECT id FROM withdrawals WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000091' AND status = 'paid'), 'UTR123456789')$$),
  'withdraw: decided');
RESET ROLE;

SELECT pg_temp.expect('the ledger balances',
  (SELECT count(*) || ' ' || sum(amount_minor) FROM ledger_entries
    WHERE withdrawal_id IN (SELECT id FROM withdrawals
      WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000091')), '2 0');
SELECT pg_temp.expect('owed goes to zero',
  app.withdrawable('bbbbbbbb-0000-4000-8000-000000000091')::text, '0');
SELECT pg_temp.expect('the next wait is a day',
  (app.withdrawal_opens_at('bbbbbbbb-0000-4000-8000-000000000091')
     = (SELECT ends_at + interval '24 hours' FROM events
         WHERE id = 'bbbbbbbb-0000-4000-8000-000000000091'))::text, 'true');

SET LOCAL ROLE app_user;
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-000000000091');
SELECT pg_temp.expect('nothing left to withdraw',
  pg_temp.request('third-key-000000001'), 'withdraw: nothing');
RESET ROLE;

-- ---- What the screens read --------------------------------------------

SELECT set_config('wd.paid', (SELECT id::text FROM withdrawals
  WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000091' AND status = 'paid'), true);
SET LOCAL ROLE app_user;
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-000000000091');
SELECT pg_temp.expect('the host sees the saved hint',
  (SELECT string_agg(destination_hint, ',')
     FROM app.event_payout_hint('bbbbbbbb-0000-4000-8000-000000000091')), '••••6789');
SELECT pg_temp.expect('the host and requester hear of it',
  (SELECT array_to_string(app.withdrawal_recipients(
     (SELECT id FROM withdrawals WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000091' AND status = 'paid')), ',')),
  'wd-host@test.local');
SELECT pg_temp.expect('the admin list is not for the host',
  pg_temp.try($$SELECT * FROM app.admin_withdrawals()$$), 'withdraw: not allowed');

SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-000000000092');
SELECT pg_temp.expect('a volunteer sees no hint',
  (SELECT count(*)::text
     FROM app.event_payout_hint('bbbbbbbb-0000-4000-8000-000000000091')), '0');
SELECT pg_temp.expect('nor who hears of it',
  (SELECT coalesce(array_length(app.withdrawal_recipients(
     current_setting('wd.paid')::uuid), 1), 0)::text), '0');

SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-000000000093');
SELECT pg_temp.expect('the admin lists them, with the event',
  (SELECT count(*) || ' ' || min(event_title) FROM app.admin_withdrawals()
     WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000091'),
  (SELECT count(*) || ' Withdrawals' FROM withdrawals
     WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000091'));
SELECT pg_temp.expect('the admin hears who to tell',
  (SELECT array_to_string(app.withdrawal_recipients(
     (SELECT id FROM app.admin_withdrawals()
       WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000091' AND status = 'paid')), ',')),
  'wd-host@test.local');
RESET ROLE;

-- ---- An event's own payout details --------------------------------------

SET LOCAL ROLE app_user;
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-000000000092');
SELECT pg_temp.expect('a volunteer cannot set the event''s own',
  pg_temp.try($$INSERT INTO payout_details (event_id, method, holder_name,
    destination_hint, destination_secret, destination_fingerprint)
    VALUES ('bbbbbbbb-0000-4000-8000-000000000091', 'upi', 'V',
    'vo••••@upi', 'c', 'DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD')$$),
  'denied');
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-000000000091');
SELECT pg_temp.expect('the host sets the event''s own',
  pg_temp.try($$INSERT INTO payout_details (event_id, method, holder_name,
    destination_hint, destination_secret, destination_fingerprint)
    VALUES ('bbbbbbbb-0000-4000-8000-000000000091', 'upi', 'Event',
    'ev••••@upi', 'event-ciphertext',
    'EEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE')$$), 'ok');
SELECT pg_temp.expect('the owner cannot be moved',
  pg_temp.try($$UPDATE payout_details
    SET user_id = 'aaaaaaaa-0000-4000-8000-000000000091'
    WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000091'$$),
  'denied');
SELECT pg_temp.expect('the event''s own wins over the default',
  (SELECT source || ' ' || destination_hint
     FROM app.event_payout_hint('bbbbbbbb-0000-4000-8000-000000000091')),
  'event ev••••@upi');
RESET ROLE;
SELECT pg_temp.expect('withdrawals go to the event''s own',
  (SELECT destination_secret
     FROM app.event_payout_details('bbbbbbbb-0000-4000-8000-000000000091')),
  'event-ciphertext');
SET LOCAL ROLE app_user;
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-000000000091');
SELECT pg_temp.expect('back to the default',
  pg_temp.try($$DELETE FROM payout_details
    WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000091'$$), 'ok');
SELECT pg_temp.expect('the default shows again',
  (SELECT source || ' ' || destination_hint
     FROM app.event_payout_hint('bbbbbbbb-0000-4000-8000-000000000091')),
  'host ••••6789');
SELECT pg_temp.try($$DELETE FROM payout_details
  WHERE user_id = 'aaaaaaaa-0000-4000-8000-000000000091'$$);
RESET ROLE;
SELECT pg_temp.expect('a default is never deleted',
  (SELECT count(*)::text FROM payout_details
     WHERE user_id = 'aaaaaaaa-0000-4000-8000-000000000091'), '1');
SELECT pg_temp.expect('set and reset are in the audit log',
  (SELECT string_agg(action, ',' ORDER BY action) FROM audit_log
     WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000091'
       AND action LIKE 'payout_details.%'),
  'payout_details.add,payout_details.reset');

-- ---- An event's own billing details -------------------------------------

SET LOCAL ROLE app_user;
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-000000000092');
SELECT pg_temp.expect('a volunteer cannot set the event''s billing',
  pg_temp.try($$INSERT INTO billing_details (event_id, legal_name, address_line1,
    city, state_code, postcode, pan_hint, pan_secret, billing_email)
    VALUES ('bbbbbbbb-0000-4000-8000-000000000091', 'V', '1 Road', 'Kochi',
    '32', '682016', '••••', 'p', 'v@test.local')$$), 'denied');
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-000000000091');
SELECT pg_temp.expect('the host sets the event''s billing',
  pg_temp.try($$INSERT INTO billing_details (event_id, legal_name, address_line1,
    city, state_code, postcode, pan_hint, pan_secret, billing_email)
    VALUES ('bbbbbbbb-0000-4000-8000-000000000091', 'Event Co', '2 Road',
    'Chennai', '33', '600001', '••••999Z', 'event-pan', 'e@test.local')$$), 'ok');
SELECT pg_temp.expect('the event''s billing wins',
  (SELECT source || ' ' || legal_name
     FROM app.event_billing_hint('bbbbbbbb-0000-4000-8000-000000000091')),
  'event Event Co');
RESET ROLE;
SELECT pg_temp.expect('withdrawals take the event''s PAN',
  (SELECT pan_secret
     FROM app.event_billing_details('bbbbbbbb-0000-4000-8000-000000000091')),
  'event-pan');
SET LOCAL ROLE app_user;
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-000000000091');
SELECT pg_temp.expect('billing back to the default',
  pg_temp.try($$DELETE FROM billing_details
    WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000091'$$), 'ok');
SELECT pg_temp.expect('the default billing shows again',
  (SELECT source || ' ' || legal_name
     FROM app.event_billing_hint('bbbbbbbb-0000-4000-8000-000000000091')),
  'host Host');
SELECT pg_temp.try($$DELETE FROM billing_details
  WHERE user_id = 'aaaaaaaa-0000-4000-8000-000000000091'$$);
RESET ROLE;
SELECT pg_temp.expect('a default billing is never deleted',
  (SELECT count(*)::text FROM billing_details
     WHERE user_id = 'aaaaaaaa-0000-4000-8000-000000000091'), '1');
SELECT pg_temp.expect('billing set and reset are in the audit log',
  (SELECT string_agg(action, ',' ORDER BY action) FROM audit_log
     WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000091'
       AND action LIKE 'billing_details.%'),
  'billing_details.add,billing_details.reset');

-- Before the wait is over: not yet.
UPDATE events SET ends_at = now() - interval '1 hour', starts_at = now() - interval '3 hours'
 WHERE id = 'bbbbbbbb-0000-4000-8000-000000000091';
SET LOCAL ROLE app_user;
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-000000000091');
SELECT pg_temp.expect('not yet', pg_temp.request('fourth-key-00000001'),
  'withdraw: not yet');
RESET ROLE;

-- Moving a sold event into the past doesn't open its money early
-- (20270109100000_payout_after_latest_end): the host moves it ten days
-- ahead, then back to long ago, and the wait still runs from ten days ahead.
CREATE TEMP TABLE logged_before AS
  SELECT count(*) AS n FROM audit_log
   WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000091' AND action = 'event.dates'
     AND actor_id = 'aaaaaaaa-0000-4000-8000-000000000091';
GRANT SELECT ON logged_before TO app_user;
SET LOCAL ROLE app_user;
SELECT pg_temp.as_person('aaaaaaaa-0000-4000-8000-000000000091');
UPDATE events SET starts_at = now() + interval '10 days',
                  ends_at = now() + interval '10 days 2 hours'
 WHERE id = 'bbbbbbbb-0000-4000-8000-000000000091';
UPDATE events SET starts_at = now() - interval '20 days',
                  ends_at = now() - interval '20 days' + interval '2 hours'
 WHERE id = 'bbbbbbbb-0000-4000-8000-000000000091';
SELECT pg_temp.expect('backdated still not yet', pg_temp.request('fifth-key-000000001'),
  'withdraw: not yet');
RESET ROLE;
SELECT pg_temp.expect('the wait runs from the latest end',
  (app.withdrawal_opens_at('bbbbbbbb-0000-4000-8000-000000000091')
     > now() + interval '10 days')::text, 'true');
SELECT pg_temp.expect('the dates still read as moved',
  (SELECT (ends_at < now())::text FROM events
    WHERE id = 'bbbbbbbb-0000-4000-8000-000000000091'), 'true');
SELECT pg_temp.expect('each date change after a sale is in the audit log',
  (SELECT (count(*) - (SELECT n FROM logged_before))::text FROM audit_log
    WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000091' AND action = 'event.dates'
      AND actor_id = 'aaaaaaaa-0000-4000-8000-000000000091'), '2');

ROLLBACK;
