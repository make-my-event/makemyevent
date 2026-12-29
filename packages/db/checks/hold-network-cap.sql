-- Unpaid holds per network (20270109110000_hold_network_cap): one network
-- holds at most 20 unpaid places of an event at once, whatever emails it
-- uses; another network still buys; a paid or lapsed hold no longer counts;
-- with no network named, nothing is capped. Rolled back.
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-0000000000c1', 'cap-host@test.local', 'Host');
INSERT INTO events (id, host_user_id, slug, title, currency, time_zone,
  starts_at, ends_at, venue_name, registration_opens_at) VALUES
  ('bbbbbbbb-0000-4000-8000-0000000000c1', 'aaaaaaaa-0000-4000-8000-0000000000c1',
   'hold-cap', 'Hold cap', 'INR', 'Asia/Kolkata', now() + interval '7 days',
   now() + interval '7 days 3 hours', 'Hall', now() - interval '2 days');
UPDATE form_fields SET required = true
 WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000c1' AND kind = 'phone';
-- ₹500 groups, no limit per booking, 60 places.
INSERT INTO ticket_types (id, event_id, name, price_minor, capacity, booking) VALUES
  ('cccccccc-0000-4000-8000-0000000000c1', 'bbbbbbbb-0000-4000-8000-0000000000c1',
   'Group', 50000, 60, 'group');
UPDATE events SET status = 'published' WHERE id = 'bbbbbbbb-0000-4000-8000-0000000000c1';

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

-- A paid checkout for this email and number of places, from this network
-- (a 32-hex hold key as the app sends it, or none).
CREATE FUNCTION pg_temp.hold(email text, quantity int, network text) RETURNS text
  LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('app.hold_network', coalesce(network, ''), true);
  RETURN pg_temp.try(format(
    'SELECT * FROM app.begin_checkout(%L, %L, %L, %L, %L::jsonb, %s, NULL, NULL, NULL)',
    'bbbbbbbb-0000-4000-8000-0000000000c1', 'cccccccc-0000-4000-8000-0000000000c1',
    'Buyer', email,
    (SELECT jsonb_agg(jsonb_build_object('field_id', f.id, 'value',
              CASE WHEN f.core = 'name' THEN to_jsonb('Buyer'::text)
                   WHEN f.core = 'email' THEN to_jsonb(email)
                   ELSE to_jsonb('+919876543210'::text) END,
              'other_text', NULL))
       FROM form_fields f
      WHERE f.event_id = 'bbbbbbbb-0000-4000-8000-0000000000c1'
        AND (f.core IN ('name', 'email') OR f.kind = 'phone') AND f.archived_at IS NULL),
    quantity));
END
$$;

GRANT EXECUTE ON FUNCTION pg_temp.try(text), pg_temp.expect(text, text, text),
  pg_temp.hold(text, int, text) TO app_user;

SET LOCAL ROLE app_user;
SELECT set_config('app.user_id', '', true);

-- Network A: 15 places, then 5 more on another throwaway email: 20, the cap.
SELECT pg_temp.expect('first hold', pg_temp.hold('a1@throwaway.test', 15,
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'), 'ok');
SELECT pg_temp.expect('up to the cap', pg_temp.hold('a2@throwaway.test', 5,
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'), 'ok');
-- One more place from A is refused, whatever the email.
SELECT pg_temp.expect('past the cap', pg_temp.hold('a3@throwaway.test', 1,
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'), 'checkout: network holds');
-- Another network still buys.
SELECT pg_temp.expect('another network', pg_temp.hold('b1@buyer.test', 2,
  'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'), 'ok');
-- No network named: not capped (the app sends none only when it can't tell).
SELECT pg_temp.expect('no network', pg_temp.hold('n1@buyer.test', 1, NULL), 'ok');
-- Something that isn't a hold key is ignored, never matched.
SELECT pg_temp.expect('not a key', pg_temp.hold('n2@buyer.test', 1, '1.2.3.4'), 'ok');
RESET ROLE;

SELECT pg_temp.expect('the key is kept on the order, not the address',
  (SELECT string_agg(coalesce(hold_network, '-'), ',' ORDER BY purchaser_email)
     FROM orders WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000c1'),
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa,aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa,'
  || 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb,-,-');

-- A's first hold lapses: its 15 places are free to hold again.
UPDATE orders SET expires_at = now() - interval '1 minute'
 WHERE purchaser_email = 'a1@throwaway.test';
SET LOCAL ROLE app_user;
SELECT pg_temp.expect('a lapsed hold no longer counts', pg_temp.hold('a3@throwaway.test', 15,
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'), 'ok');
RESET ROLE;

-- Nor does one that was paid for (here settled with no place left, which
-- needs no registration in this fixture).
UPDATE orders SET status = 'paid_no_place', paid_at = now(), cf_payment_id = 'cap-paid-1'
 WHERE purchaser_email = 'a2@throwaway.test';
SET LOCAL ROLE app_user;
SELECT pg_temp.expect('a paid hold no longer counts', pg_temp.hold('a4@throwaway.test', 5,
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'), 'ok');
RESET ROLE;

ROLLBACK;
