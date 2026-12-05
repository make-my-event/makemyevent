-- Advanced settings (20261207090000_advanced_settings): team tickets (a
-- leader and named members, each their own place and email, within the
-- ticket's team size), a group with no limit per booking (up to the places
-- left, at most 50), a paid team settled member by member, and scanning
-- out and back in. Rolled back.
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-000000000091', 'adv-host@test.local', 'Host');
INSERT INTO events (id, host_user_id, slug, title, currency, time_zone,
  starts_at, ends_at, venue_name, registration_opens_at) VALUES
  ('bbbbbbbb-0000-4000-8000-000000000091', 'aaaaaaaa-0000-4000-8000-000000000091',
   'advanced-settings', 'Advanced', 'INR', 'Asia/Kolkata', now() + interval '7 days',
   now() + interval '7 days 3 hours', 'Hall', now() - interval '2 days');
UPDATE form_fields SET required = true
 WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000091' AND kind = 'phone';
INSERT INTO ticket_types (id, event_id, name, price_minor, capacity, booking,
  max_per_person, team_min, team_max, waitlist_enabled) VALUES
  -- Free teams of 2 to 4, with a waiting list (which teams don't use).
  ('cccccccc-0000-4000-8000-000000000091', 'bbbbbbbb-0000-4000-8000-000000000091',
   'Team', 0, NULL, 'team', NULL, 2, 4, true),
  -- Free groups, no limit per booking, 60 places.
  ('cccccccc-0000-4000-8000-000000000092', 'bbbbbbbb-0000-4000-8000-000000000091',
   'Group', 0, 60, 'group', NULL, NULL, NULL, false),
  -- ₹500 teams of 3.
  ('cccccccc-0000-4000-8000-000000000093', 'bbbbbbbb-0000-4000-8000-000000000091',
   'Paid team', 50000, NULL, 'team', NULL, 3, 3, false);
UPDATE events SET status = 'published' WHERE id = 'bbbbbbbb-0000-4000-8000-000000000091';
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

CREATE FUNCTION pg_temp.answers(email text) RETURNS jsonb
  LANGUAGE sql AS $$
  SELECT jsonb_agg(jsonb_build_object('field_id', f.id, 'value',
           CASE WHEN f.core = 'name' THEN to_jsonb('Lead'::text)
                WHEN f.core = 'email' THEN to_jsonb(email)
                ELSE to_jsonb('+919876543210'::text) END,
           'other_text', NULL))
    FROM form_fields f
   WHERE f.event_id = 'bbbbbbbb-0000-4000-8000-000000000091'
     AND (f.core IN ('name', 'email') OR f.kind = 'phone') AND f.archived_at IS NULL
$$;

-- A team named "Bits" with these members' emails (names m1, m2, ...).
CREATE FUNCTION pg_temp.team(emails text[]) RETURNS jsonb
  LANGUAGE sql AS $$
  SELECT jsonb_build_object('name', ' Bits ', 'members', coalesce(jsonb_agg(
    jsonb_build_object('name', 'm' || i, 'email', emails[i]) ORDER BY i), '[]'::jsonb))
    FROM generate_subscripts(emails, 1) i
$$;

CREATE FUNCTION pg_temp.book(ticket text, email text, quantity int, team jsonb,
  waitlist boolean DEFAULT false) RETURNS text
  LANGUAGE sql AS $$
  SELECT pg_temp.try(format(
    'SELECT * FROM app.register_self(%L, %L, %L, %L, %L::jsonb, %L, %s, %L::jsonb)',
    'bbbbbbbb-0000-4000-8000-000000000091', ticket, 'Lead', email,
    pg_temp.answers(email), waitlist, quantity, team))
$$;

GRANT EXECUTE ON FUNCTION pg_temp.try(text), pg_temp.expect(text, text, text),
  pg_temp.answers(text), pg_temp.team(text[]),
  pg_temp.book(text, text, int, jsonb, boolean) TO app_user;
GRANT SELECT ON form_fields TO app_user;

SET LOCAL ROLE app_user;

-- Teams.
SELECT pg_temp.expect('a team ticket needs a team',
  pg_temp.book('cccccccc-0000-4000-8000-000000000091', 'l1@test.local', 2, NULL),
  'registration: team needed');
SELECT pg_temp.expect('too small',
  pg_temp.book('cccccccc-0000-4000-8000-000000000091', 'l1@test.local', 1,
    pg_temp.team(ARRAY[]::text[])), 'registration: team size');
SELECT pg_temp.expect('too big',
  pg_temp.book('cccccccc-0000-4000-8000-000000000091', 'l1@test.local', 5,
    pg_temp.team(ARRAY['a@t.local', 'b@t.local', 'c@t.local', 'd@t.local'])),
  'registration: too many');
SELECT pg_temp.expect('the leader as a member',
  pg_temp.book('cccccccc-0000-4000-8000-000000000091', 'l1@test.local', 2,
    pg_temp.team(ARRAY['L1@test.local'])), 'registration: member twice');
SELECT pg_temp.expect('no waiting list for teams',
  pg_temp.book('cccccccc-0000-4000-8000-000000000091', 'l1@test.local', 1,
    NULL, true), 'registration: no waitlist');
SELECT pg_temp.expect('a team of three',
  pg_temp.book('cccccccc-0000-4000-8000-000000000091', 'l1@test.local', 3,
    pg_temp.team(ARRAY['a@test.local', 'b@test.local'])), 'ok');
SELECT pg_temp.expect('a member already in another team',
  pg_temp.book('cccccccc-0000-4000-8000-000000000091', 'l2@test.local', 2,
    pg_temp.team(ARRAY['b@test.local'])),
  'registration: member registered b@test.local');
SELECT pg_temp.expect('a member registering alone gets only their own pass',
  (SELECT string_agg(format('%s:%s', outcome, attendee_email), ',')
     FROM app.register_self('bbbbbbbb-0000-4000-8000-000000000091',
       'cccccccc-0000-4000-8000-000000000092', 'Bee', 'b@test.local',
       pg_temp.answers('b@test.local'), false, 1, NULL)),
  'exists:b@test.local');
SELECT pg_temp.expect('a team sent for a ticket that is not for teams',
  pg_temp.book('cccccccc-0000-4000-8000-000000000092', 'g@test.local', 2,
    pg_temp.team(ARRAY['h@test.local'])), 'registration: bad input');

-- A group with no limit: up to the places left (60), at most 50.
SELECT pg_temp.expect('51 at once',
  pg_temp.book('cccccccc-0000-4000-8000-000000000092', 'g@test.local', 51, NULL),
  'registration: bad input');
SELECT pg_temp.expect('50 at once',
  pg_temp.book('cccccccc-0000-4000-8000-000000000092', 'g@test.local', 50, NULL),
  'ok');
SELECT pg_temp.expect('then only ten left',
  pg_temp.book('cccccccc-0000-4000-8000-000000000092', 'h@test.local', 11, NULL),
  'registration: only 10 left');

-- A paid team of three, held.
SELECT pg_temp.expect('paid team held',
  pg_temp.try(format('SELECT * FROM app.begin_checkout(%L, %L, %L, %L, %L::jsonb, 3, %L::jsonb)',
    'bbbbbbbb-0000-4000-8000-000000000091', 'cccccccc-0000-4000-8000-000000000093',
    'Lead', 'p@test.local', pg_temp.answers('p@test.local'),
    pg_temp.team(ARRAY['q@test.local', 'r@test.local']))), 'ok');

RESET ROLE;

SELECT pg_temp.expect('the team: one booking, each member their own place',
  (SELECT string_agg(format('%s:%s:%s:%s', r.booking_seat, r.attendee_email,
     r.team_name, (SELECT count(*) FROM registration_answers a
                    WHERE a.registration_id = r.id)), ',' ORDER BY r.booking_seat)
     FROM registrations r
    WHERE r.booking_id = (SELECT booking_id FROM registrations
                           WHERE attendee_email = 'l1@test.local')
   HAVING count(DISTINCT r.user_id) = 0),
  '1:l1@test.local:Bits:3,2:a@test.local:Bits:0,3:b@test.local:Bits:0');
SELECT pg_temp.expect('the order: priced for three, the team kept',
  (SELECT format('%s:%s:%s', quantity, total_minor, team ->> 'name')
     FROM orders WHERE purchaser_email = 'p@test.local' AND status = 'pending'),
  '3:156000:Bits');

SELECT id AS team_order FROM orders
 WHERE purchaser_email = 'p@test.local' AND status = 'pending' \gset
GRANT EXECUTE ON FUNCTION pg_temp.expect(text, text, text) TO app_payments;
SET LOCAL ROLE app_payments;
SELECT pg_temp.expect('settled to each member',
  (SELECT string_agg(format('%s:%s', outcome, attendee_email), ',')
     FROM app.settle_payment(:'team_order'::uuid, 'cf-team-check', 156000, 'INR')),
  'paid:p@test.local,paid:q@test.local,paid:r@test.local');
RESET ROLE;

-- Check-out: off by default; on, scanned out and back in.
INSERT INTO check_ins (registration_id, event_id, method)
SELECT id, event_id, 'scan' FROM registrations WHERE attendee_email = 'a@test.local';
SELECT pg_temp.expect('out while check-out is off',
  pg_temp.try($$UPDATE check_ins SET out_at = now()
     WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000091'$$),
  'check-out off');
UPDATE events SET checkout_enabled = true
 WHERE id = 'bbbbbbbb-0000-4000-8000-000000000091';
SELECT pg_temp.expect('out',
  pg_temp.try($$UPDATE check_ins SET out_at = '2000-01-01'
     WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000091'$$), 'ok');
SELECT pg_temp.expect('stamped by the database, not the writer',
  (SELECT (out_at > now() - interval '1 minute')::text FROM check_ins
    WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000091'), 'true');
SELECT pg_temp.expect('back in',
  pg_temp.try($$UPDATE check_ins SET out_at = NULL
     WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000091'$$), 'ok');
SELECT pg_temp.expect('inside again',
  (SELECT count(*)::text FROM check_ins
    WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000091' AND out_at IS NULL),
  '1');

ROLLBACK;
