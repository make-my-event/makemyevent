-- Waiting-list offers (20261218110000_waitlist_offers): people waiting come
-- first; "Waitlist on" sends everyone to the list; Automatic offers a freed
-- place to the next in line and holds it; an offer not claimed in time
-- lapses and passes to the next; the team can offer by hand; a free offer
-- is claimed, and a paid one is paid for and settled into the same place.
-- Rolled back.
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-0000000000c1', 'wait-host@test.local', 'Host');
INSERT INTO events (id, host_user_id, slug, title, currency, time_zone,
  starts_at, ends_at, venue_name, registration_opens_at, capacity) VALUES
  ('bbbbbbbb-0000-4000-8000-0000000000c1', 'aaaaaaaa-0000-4000-8000-0000000000c1',
   'waitlist-offers', 'Waitlist', 'INR', 'Asia/Kolkata',
   now() + interval '7 days', now() + interval '7 days 3 hours', 'Hall',
   now() - interval '2 days', NULL);
UPDATE form_fields SET required = true
 WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000c1' AND kind = 'phone';
-- Free, 2 places, Automatic. Paid (₹500), 1 place, Automatic. Free with
-- "Waitlist on" at 1, Manual.
INSERT INTO ticket_types (id, event_id, name, capacity, price_minor,
  waitlist_enabled, waitlist_auto, waitlist_after) VALUES
  ('cccccccc-0000-4000-8000-0000000000c1', 'bbbbbbbb-0000-4000-8000-0000000000c1',
   'Free', 2, 0, true, true, NULL),
  ('cccccccc-0000-4000-8000-0000000000c2', 'bbbbbbbb-0000-4000-8000-0000000000c1',
   'Paid', 1, 50000, true, true, NULL),
  ('cccccccc-0000-4000-8000-0000000000c3', 'bbbbbbbb-0000-4000-8000-0000000000c1',
   'Approval', NULL, 0, true, false, 1);
UPDATE events SET status = 'published' WHERE id = 'bbbbbbbb-0000-4000-8000-0000000000c1';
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

CREATE FUNCTION pg_temp.register(ticket text, email text, waitlist boolean) RETURNS text
  LANGUAGE sql AS $$
  SELECT pg_temp.try(format(
    'SELECT * FROM app.register_self(%L, %L, %L, %L, %L::jsonb, %L, 1, NULL)',
    'bbbbbbbb-0000-4000-8000-0000000000c1', ticket, 'Guest', email,
    (SELECT jsonb_agg(jsonb_build_object('field_id', f.id, 'value',
              CASE WHEN f.core = 'name' THEN to_jsonb('Guest'::text)
                   WHEN f.core = 'email' THEN to_jsonb(email)
                   ELSE to_jsonb('+919876543210'::text) END, 'other_text', NULL))
       FROM form_fields f
      WHERE f.event_id = 'bbbbbbbb-0000-4000-8000-0000000000c1'
        AND (f.core IN ('name', 'email') OR f.kind = 'phone')
        AND f.archived_at IS NULL),
    waitlist))
$$;

CREATE FUNCTION pg_temp.status(email text) RETURNS text
  LANGUAGE sql AS $$
  SELECT status || CASE WHEN offer_lapsed_at IS NOT NULL THEN ':lapsed'
                        WHEN offer_expires_at > now() THEN ':offered'
                        ELSE '' END
    FROM registrations WHERE attendee_email = email
     AND event_id = 'bbbbbbbb-0000-4000-8000-0000000000c1'
$$;

CREATE FUNCTION pg_temp.id(email text) RETURNS uuid
  LANGUAGE sql AS $$
  SELECT id FROM registrations WHERE attendee_email = email
     AND event_id = 'bbbbbbbb-0000-4000-8000-0000000000c1'
$$;

-- Free: two in, then the list.
SELECT pg_temp.expect('free 1', pg_temp.register('cccccccc-0000-4000-8000-0000000000c1', 'f1@test.local', false), 'ok');
SELECT pg_temp.expect('free 2', pg_temp.register('cccccccc-0000-4000-8000-0000000000c1', 'f2@test.local', false), 'ok');
SELECT pg_temp.expect('free full', pg_temp.register('cccccccc-0000-4000-8000-0000000000c1', 'w1@test.local', false), 'ticket full');
SELECT pg_temp.expect('w1 joins', pg_temp.register('cccccccc-0000-4000-8000-0000000000c1', 'w1@test.local', true), 'ok');
SELECT pg_temp.expect('w2 joins', pg_temp.register('cccccccc-0000-4000-8000-0000000000c1', 'w2@test.local', true), 'ok');
-- One transaction shares one time: the order they joined, made explicit.
UPDATE registrations SET created_at = now() - interval '2 minutes' WHERE attendee_email = 'w1@test.local';
UPDATE registrations SET created_at = now() - interval '1 minute' WHERE attendee_email = 'w2@test.local';

-- A place frees: Automatic offers it to the first in line, and holds it,
-- so the next person registering is sent to the list.
UPDATE registrations SET status = 'cancelled' WHERE id = pg_temp.id('f1@test.local');
SELECT pg_temp.expect('offers to email',
  (SELECT string_agg(attendee_email, ',') FROM app.waitlist_due('bbbbbbbb-0000-4000-8000-0000000000c1')),
  'w1@test.local');
SELECT pg_temp.expect('w1 offered', pg_temp.status('w1@test.local'), 'waitlisted:offered');
SELECT pg_temp.expect('w2 still waiting', pg_temp.status('w2@test.local'), 'waitlisted');
SELECT pg_temp.expect('others wait', pg_temp.register('cccccccc-0000-4000-8000-0000000000c1', 'x@test.local', false), 'ticket full');
SELECT app.mark_offer_sent(pg_temp.id('w1@test.local'));
SELECT pg_temp.expect('sent once',
  (SELECT count(registration_id)::text FROM app.waitlist_due('bbbbbbbb-0000-4000-8000-0000000000c1')), '0');

-- Not claimed in time: it lapses, and the place goes to the next.
UPDATE registrations SET offer_expires_at = now() - interval '1 second'
 WHERE id = pg_temp.id('w1@test.local');
SELECT pg_temp.expect('next offered',
  (SELECT string_agg(attendee_email, ',') FROM app.waitlist_due('bbbbbbbb-0000-4000-8000-0000000000c1')),
  'w2@test.local');
SELECT pg_temp.expect('w1 lapsed', pg_temp.status('w1@test.local'), 'waitlisted:lapsed');
SELECT pg_temp.expect('lapsed can''t claim',
  pg_temp.try(format('SELECT * FROM app.claim_offer(%L, %L)', pg_temp.id('w1@test.local'),
    'bbbbbbbb-0000-4000-8000-0000000000c1')),
  'waitlist: no offer');

-- Registration paused: no claiming, as no registering.
UPDATE events SET registration_paused_at = now() WHERE id = 'bbbbbbbb-0000-4000-8000-0000000000c1';
SELECT pg_temp.expect('paused, no claim',
  pg_temp.try(format('SELECT * FROM app.claim_offer(%L, %L)', pg_temp.id('w2@test.local'),
    'bbbbbbbb-0000-4000-8000-0000000000c1')),
  'registration: paused');
UPDATE events SET registration_paused_at = NULL WHERE id = 'bbbbbbbb-0000-4000-8000-0000000000c1';

-- w2 claims: confirmed, the offer gone.
SELECT pg_temp.expect('w2 claims',
  pg_temp.try(format('SELECT * FROM app.claim_offer(%L, %L)', pg_temp.id('w2@test.local'),
    'bbbbbbbb-0000-4000-8000-0000000000c1')),
  'ok');
SELECT pg_temp.expect('w2 in', pg_temp.status('w2@test.local'), 'confirmed');

-- Full again; the team offers w1 again by hand: no room.
SELECT pg_temp.expect('manual offer needs the team',
  pg_temp.try(format('SELECT app.offer_place(%L)', pg_temp.id('w1@test.local'))),
  'not allowed');

-- Paid, 1 place: one buys it; the next joins the list (free to join).
SELECT pg_temp.expect('paid list joined',
  pg_temp.register('cccccccc-0000-4000-8000-0000000000c2', 'p1@test.local', true), 'ok');
SELECT pg_temp.expect('paid not joined at checkout without waiting',
  pg_temp.register('cccccccc-0000-4000-8000-0000000000c2', 'p2@test.local', false), 'registration: paid');
-- Someone waits, so checkout sends others to the list.
SELECT pg_temp.expect('checkout waits for the list',
  pg_temp.try($q$SELECT * FROM app.begin_checkout('bbbbbbbb-0000-4000-8000-0000000000c1',
    'cccccccc-0000-4000-8000-0000000000c2', 'Guest', 'p3@test.local',
    (SELECT jsonb_agg(jsonb_build_object('field_id', f.id, 'value',
       CASE WHEN f.core = 'name' THEN to_jsonb('Guest'::text)
            WHEN f.core = 'email' THEN to_jsonb('p3@test.local'::text)
            ELSE to_jsonb('+919876543210'::text) END))
       FROM form_fields f WHERE f.event_id = 'bbbbbbbb-0000-4000-8000-0000000000c1'
        AND (f.core IN ('name', 'email') OR f.kind = 'phone') AND f.archived_at IS NULL),
    1, NULL)$q$),
  'registration: waitlist first');
-- The place is free, so Automatic offers it to p1, who pays for it.
SELECT pg_temp.expect('p1 offered',
  (SELECT string_agg(attendee_email, ',') FROM app.waitlist_due('bbbbbbbb-0000-4000-8000-0000000000c1')),
  'p1@test.local');
SELECT pg_temp.expect('p1 begins paying',
  pg_temp.try(format('SELECT * FROM app.begin_offer_checkout(%L, %L)', pg_temp.id('p1@test.local'),
    'bbbbbbbb-0000-4000-8000-0000000000c1')),
  'ok');
-- The offer's time passes while paying: it doesn't lapse.
UPDATE registrations SET offer_expires_at = now() - interval '1 second'
 WHERE id = pg_temp.id('p1@test.local');
SELECT count(*) FROM app.waitlist_due('bbbbbbbb-0000-4000-8000-0000000000c1');
SELECT pg_temp.expect('paying keeps the offer', pg_temp.status('p1@test.local'), 'waitlisted');
SELECT pg_temp.expect('held once, not twice',
  (SELECT ticket_held::text FROM app.held_places('bbbbbbbb-0000-4000-8000-0000000000c1',
    'cccccccc-0000-4000-8000-0000000000c2')), '0');
-- Settled: the waitlisted place itself is confirmed, and the money booked.
SELECT pg_temp.expect('settled',
  (SELECT outcome FROM app.settle_payment(
     (SELECT id FROM orders WHERE offer_registration_id = pg_temp.id('p1@test.local')),
     'cf-test-1',
     (SELECT total_minor FROM orders WHERE offer_registration_id = pg_temp.id('p1@test.local')),
     'INR')),
  'paid');
SELECT pg_temp.expect('p1 in', pg_temp.status('p1@test.local'), 'confirmed');
SELECT pg_temp.expect('one place for p1',
  (SELECT count(*)::text FROM registrations WHERE attendee_email = 'p1@test.local'), '1');
SELECT pg_temp.expect('ledger',
  (SELECT count(*)::text FROM ledger_entries WHERE order_id =
     (SELECT id FROM orders WHERE offer_registration_id = pg_temp.id('p1@test.local'))), '4');

-- "Waitlist on" at 1, Manual: the first is in, the second waits even with
-- room, and nothing is offered until the team does.
SELECT pg_temp.expect('approval 1', pg_temp.register('cccccccc-0000-4000-8000-0000000000c3', 'a1@test.local', false), 'ok');
SELECT pg_temp.expect('approval 2 waits', pg_temp.register('cccccccc-0000-4000-8000-0000000000c3', 'a2@test.local', false), 'registration: waitlist first');
SELECT pg_temp.expect('approval 2 joins', pg_temp.register('cccccccc-0000-4000-8000-0000000000c3', 'a2@test.local', true), 'ok');
SELECT pg_temp.expect('manual: nothing offered',
  (SELECT count(registration_id)::text FROM app.waitlist_due('bbbbbbbb-0000-4000-8000-0000000000c1')), '0');
-- Given a place by the team directly: confirmed, any offer cleared.
UPDATE registrations SET status = 'confirmed' WHERE id = pg_temp.id('a2@test.local');
SELECT pg_temp.expect('given a place', pg_temp.status('a2@test.local'), 'confirmed');

ROLLBACK;
