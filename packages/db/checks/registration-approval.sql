-- Registration approval (20270102090000_registration_approval): a ticket
-- that needs approval takes applications, free or paid, which hold no
-- place; only the team's accept or reject moves them, each kept in the
-- history; accepting a free one confirms it and a paid one offers it, both
-- refused once the ticket is full; a rejection may allow the answers to be
-- sent again; a pending application can be withdrawn. Rolled back.
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-0000000000f1', 'approval-host@test.local', 'Host');
INSERT INTO events (id, host_user_id, slug, title, currency, time_zone,
  starts_at, ends_at, venue_name, registration_opens_at) VALUES
  ('bbbbbbbb-0000-4000-8000-0000000000f1', 'aaaaaaaa-0000-4000-8000-0000000000f1',
   'approval-check', 'Approval', 'INR', 'Asia/Kolkata', now() + interval '7 days',
   now() + interval '7 days 3 hours', 'Hall', now() - interval '2 days');
UPDATE form_fields SET required = true
 WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000f1' AND kind = 'phone';
INSERT INTO ticket_types (id, event_id, name, price_minor, capacity, position,
  needs_approval, offer_hours) VALUES
  ('cccccccc-0000-4000-8000-0000000000f1', 'bbbbbbbb-0000-4000-8000-0000000000f1',
   'Free, by approval', 0, 1, 0, true, 24),
  ('cccccccc-0000-4000-8000-0000000000f2', 'bbbbbbbb-0000-4000-8000-0000000000f1',
   'Paid, by approval', 50000, 1, 1, true, 48),
  ('cccccccc-0000-4000-8000-0000000000f3', 'bbbbbbbb-0000-4000-8000-0000000000f1',
   'Group', 0, NULL, 2, false, 24);
UPDATE ticket_types SET booking = 'group'
 WHERE id = 'cccccccc-0000-4000-8000-0000000000f3';
UPDATE events SET status = 'published' WHERE id = 'bbbbbbbb-0000-4000-8000-0000000000f1';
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
           CASE WHEN f.core = 'name' THEN to_jsonb('Guest'::text)
                WHEN f.core = 'email' THEN to_jsonb(email)
                ELSE to_jsonb('+919876543210'::text) END,
           'other_text', NULL))
    FROM form_fields f
   WHERE f.event_id = 'bbbbbbbb-0000-4000-8000-0000000000f1' AND f.archived_at IS NULL
     AND (f.core IN ('name', 'email') OR f.kind = 'phone')
$$;

CREATE FUNCTION pg_temp.apply(ticket text, email text) RETURNS text
  LANGUAGE sql AS $$
  SELECT pg_temp.try(format(
    'SELECT * FROM app.register_self(%L, %L, %L, %L, %L::jsonb, false, 1, NULL)',
    'bbbbbbbb-0000-4000-8000-0000000000f1', 'cccccccc-0000-4000-8000-0000000000' || ticket,
    'Guest', email, pg_temp.answers(email)))
$$;

CREATE FUNCTION pg_temp.id(email text) RETURNS uuid
  -- Reads as the owner: the guest has no session to see their row by.
  LANGUAGE sql SECURITY DEFINER AS $$
  SELECT r.id FROM registrations r
   WHERE r.event_id = 'bbbbbbbb-0000-4000-8000-0000000000f1' AND r.attendee_email = email
$$;

CREATE FUNCTION pg_temp.status(email text) RETURNS text
  -- Reads as the owner: the guest has no session to see their row by.
  LANGUAGE sql SECURITY DEFINER AS $$
  SELECT r.status FROM registrations r
   WHERE r.event_id = 'bbbbbbbb-0000-4000-8000-0000000000f1' AND r.attendee_email = email
$$;

CREATE FUNCTION pg_temp.reg(email text) RETURNS SETOF registrations
  LANGUAGE sql SECURITY DEFINER AS $$
  SELECT * FROM registrations r
   WHERE r.event_id = 'bbbbbbbb-0000-4000-8000-0000000000f1' AND r.attendee_email = email
$$;

CREATE FUNCTION pg_temp.review(email text, accept boolean, reason text DEFAULT NULL,
  allow boolean DEFAULT false) RETURNS text
  LANGUAGE sql AS $$
  SELECT pg_temp.try(format('SELECT * FROM app.review_registration(%L, %L, %L, %L)',
    pg_temp.id(email), accept, reason, allow))
$$;

CREATE FUNCTION pg_temp.resubmit(email text, name text, answer_email text DEFAULT NULL)
  RETURNS text
  LANGUAGE sql AS $$
  SELECT pg_temp.try(format('SELECT app.resubmit_registration(%L, %L, %L, %L::jsonb)',
    pg_temp.id(email), 'bbbbbbbb-0000-4000-8000-0000000000f1', name,
    pg_temp.answers(coalesce(answer_email, email))))
$$;

CREATE FUNCTION pg_temp.taken(ticket text) RETURNS text
  -- Reads as the owner: the guest has no session to see their row by.
  LANGUAGE sql SECURITY DEFINER AS $$
  SELECT t.registered_count::text FROM ticket_types t
   WHERE t.id = ('cccccccc-0000-4000-8000-0000000000' || ticket)::uuid
$$;

GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO app_user;
GRANT SELECT ON form_fields TO app_user;

-- The switch: one place a booking, and no waiting list.
SELECT pg_temp.expect('approval on a group ticket',
  pg_temp.try($$UPDATE ticket_types SET needs_approval = true
    WHERE id = 'cccccccc-0000-4000-8000-0000000000f3'$$),
  'new row for relation "ticket_types" violates check constraint "ticket_types_approval"');
SELECT pg_temp.expect('approval with a waiting list',
  pg_temp.try($$UPDATE ticket_types SET waitlist_enabled = true
    WHERE id = 'cccccccc-0000-4000-8000-0000000000f1'$$),
  'new row for relation "ticket_types" violates check constraint "ticket_types_approval"');

SET LOCAL ROLE app_user;

-- Applying: pending, no place held, nothing paid.
SELECT pg_temp.expect('paid approval ticket is not bought at checkout',
  pg_temp.try(format(
    'SELECT * FROM app.begin_checkout(%L, %L, %L, %L, %L::jsonb, 1, NULL)',
    'bbbbbbbb-0000-4000-8000-0000000000f1', 'cccccccc-0000-4000-8000-0000000000f2',
    'Guest', 'p0@test.local', pg_temp.answers('p0@test.local'))),
  'registration: needs approval');
SELECT pg_temp.expect('a1 applies', pg_temp.apply('f1', 'a1@test.local'), 'ok');
SELECT pg_temp.expect('a2 applies past the one place', pg_temp.apply('f1', 'a2@test.local'), 'ok');
SELECT pg_temp.expect('p1 applies for the paid one', pg_temp.apply('f2', 'p1@test.local'), 'ok');
SELECT pg_temp.expect('p2 applies for the paid one', pg_temp.apply('f2', 'p2@test.local'), 'ok');
SELECT pg_temp.expect('a1 pending', pg_temp.status('a1@test.local'), 'pending');
SELECT pg_temp.expect('p1 pending', pg_temp.status('p1@test.local'), 'pending');
SELECT pg_temp.expect('no place held', pg_temp.taken('f1'), '0');
-- Applying again is the same application, and sends no pass.
SELECT pg_temp.expect('a1 again', (SELECT outcome || '/' || send_pass
  FROM app.register_self('bbbbbbbb-0000-4000-8000-0000000000f1',
    'cccccccc-0000-4000-8000-0000000000f1', 'Guest', 'a1@test.local',
    pg_temp.answers('a1@test.local'), false, 1, NULL)), 'exists/false');

-- Only the team, and only by accept or reject.
SELECT set_config('app.aal', 'aal2', true);
SELECT pg_temp.expect('not the team', pg_temp.review('a1@test.local', true), 'not allowed');
SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-0000000000f1', true);
-- As the owner, past row security: the trigger refuses even that.
RESET ROLE;
SELECT pg_temp.expect('a row edit accepts',
  pg_temp.try(format($$UPDATE registrations SET status = 'confirmed' WHERE id = %L$$,
    pg_temp.id('a1@test.local'))),
  'review: use accept or reject');
SELECT pg_temp.expect('a row edit rejects',
  pg_temp.try(format($$UPDATE registrations SET status = 'rejected' WHERE id = %L$$,
    pg_temp.id('a1@test.local'))),
  'review: use accept or reject');
SELECT pg_temp.expect('a row edit approves',
  pg_temp.try(format($$UPDATE registrations SET approved_at = now() WHERE id = %L$$,
    pg_temp.id('a1@test.local'))),
  'review: use accept or reject');
SET LOCAL ROLE app_user;
SELECT pg_temp.expect('accept with a reason',
  pg_temp.review('a1@test.local', true, 'Welcome'), 'review: bad input');

-- Free: accepted is confirmed, and takes the place.
SELECT pg_temp.expect('accept a1', pg_temp.review('a1@test.local', true), 'ok');
SELECT pg_temp.expect('a1 confirmed', pg_temp.status('a1@test.local'), 'confirmed');
SELECT pg_temp.expect('a1 sent', (SELECT (ticket_sent_at IS NOT NULL AND approved_at IS NOT NULL)::text
  FROM pg_temp.reg('a1@test.local')), 'true');
SELECT pg_temp.expect('place taken', pg_temp.taken('f1'), '1');
SELECT pg_temp.expect('accept a2: full', pg_temp.review('a2@test.local', true), 'ticket full');
SELECT pg_temp.expect('a1 again: decided', pg_temp.review('a1@test.local', true),
  'review: not pending');

-- Rejected, allowed to resubmit.
SELECT pg_temp.expect('reject a2',
  pg_temp.review('a2@test.local', false, '  Full this time  ', true), 'ok');
SELECT pg_temp.expect('a2 rejected', (SELECT status || '/' || review_reason || '/' || resubmit_allowed
  FROM pg_temp.reg('a2@test.local')), 'rejected/Full this time/true');
SELECT pg_temp.expect('reject again', pg_temp.review('a2@test.local', false), 'review: not pending');
SELECT set_config('app.user_id', '', true);
SELECT pg_temp.expect('guest sees the reason and the form',
  (SELECT (v ->> 'reason') || '/' || (v ->> 'resubmit') || '/'
     || (jsonb_array_length(v -> 'questions') > 0)::text || '/'
     || (v -> 'answers' <> '{}'::jsonb)::text
     FROM (SELECT app.application_view(pg_temp.id('a2@test.local'),
       'bbbbbbbb-0000-4000-8000-0000000000f1') AS v) x),
  'Full this time/true/true/true');
SELECT pg_temp.expect('application view needs the right event',
  (SELECT coalesce(app.application_view(pg_temp.id('a2@test.local'),
     'bbbbbbbb-0000-4000-8000-0000000000f2')::text, 'null')),
  'null');
SELECT pg_temp.expect('resubmit with another email',
  pg_temp.resubmit('a2@test.local', 'Asha', 'other@test.local'), 'registration: bad input');
SELECT pg_temp.expect('a2 resubmits', pg_temp.resubmit('a2@test.local', 'Asha'), 'ok');
SELECT pg_temp.expect('a2 pending again', (SELECT status || '/' || attendee_name || '/'
  || coalesce(review_reason, '-') || '/' || resubmit_allowed
  FROM pg_temp.reg('a2@test.local')), 'pending/Asha/-/false');
SELECT pg_temp.expect('resubmit twice', pg_temp.resubmit('a2@test.local', 'Asha'),
  'review: no resubmit');

-- Rejected for good.
SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-0000000000f1', true);
SELECT pg_temp.expect('reject a2 for good', pg_temp.review('a2@test.local', false), 'ok');
SELECT set_config('app.user_id', '', true);
SELECT pg_temp.expect('no resubmit allowed', pg_temp.resubmit('a2@test.local', 'Asha'),
  'review: no resubmit');
SELECT pg_temp.expect('no form once rejected for good',
  (SELECT (v ->> 'resubmit') || '/' || coalesce(v ->> 'questions', 'none')
     FROM (SELECT app.application_view(pg_temp.id('a2@test.local'),
       'bbbbbbbb-0000-4000-8000-0000000000f1') AS v) x),
  'false/none');

-- Paid: accepted is an offer to pay, which holds the place.
SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-0000000000f1', true);
SELECT pg_temp.expect('accept p1', pg_temp.review('p1@test.local', true), 'ok');
SELECT pg_temp.expect('p1 offered', (SELECT status || '/'
  || (offer_expires_at BETWEEN now() + interval '47 hours' AND now() + interval '49 hours')
  FROM pg_temp.reg('p1@test.local')), 'waitlisted/true');
SELECT pg_temp.expect('accept p2: the offer holds the place',
  pg_temp.review('p2@test.local', true), 'ticket full');
SELECT set_config('app.user_id', '', true);
SELECT pg_temp.expect('p1 starts paying',
  pg_temp.try(format('SELECT * FROM app.begin_offer_checkout(%L, %L)',
    pg_temp.id('p1@test.local'), 'bbbbbbbb-0000-4000-8000-0000000000f1')), 'ok');

-- Withdrawn: a pending paid application, as no money has moved.
SELECT pg_temp.expect('p2 withdraws',
  pg_temp.try(format('SELECT * FROM app.cancel_self(%L, %L)',
    pg_temp.id('p2@test.local'), 'bbbbbbbb-0000-4000-8000-0000000000f1')), 'ok');
SELECT pg_temp.expect('p2 cancelled', pg_temp.status('p2@test.local'), 'cancelled');

-- The history: the team reads it, nobody writes it but the functions.
-- (One transaction here, so one timestamp: sorted by decision.)
SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-0000000000f1', true);
SELECT pg_temp.expect('a2 history', (SELECT string_agg(decision, ',' ORDER BY decision)
  || '/' || count(*) FILTER (WHERE answers IS NOT NULL)
  FROM registration_reviews WHERE registration_id = pg_temp.id('a2@test.local')),
  'rejected,rejected,resubmitted/1');
SELECT pg_temp.expect('team cannot write history',
  pg_temp.try(format($$INSERT INTO registration_reviews (registration_id, event_id, decision)
    VALUES (%L, %L, 'accepted')$$, pg_temp.id('a2@test.local'),
    'bbbbbbbb-0000-4000-8000-0000000000f1')),
  'permission denied for table registration_reviews');
RESET ROLE;
SELECT pg_temp.expect('history is append only',
  pg_temp.try($$UPDATE registration_reviews SET reason = 'x'
    WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000f1'$$),
  'review history is append only');

ROLLBACK;
