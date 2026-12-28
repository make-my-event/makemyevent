-- Goodies (20270107090000_goodies): only the team hands out, only through
-- app.hand_out_goodie; a guest gets an item once checked in, on a ticket
-- it's for, once (once each day for an each-day item), while stock lasts in
-- units; undo is the organizer's, or the giver's for two minutes; an item
-- handed out can't be deleted; a duplicated event keeps its items. Rolled
-- back.
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-0000000000a1', 'goodie-host@test.local', 'Host'),
  ('aaaaaaaa-0000-4000-8000-0000000000a2', 'goodie-helper@test.local', 'Helper'),
  ('aaaaaaaa-0000-4000-8000-0000000000a3', 'goodie-stranger@test.local', 'Stranger');
-- A: one day, today. B: yesterday and today (the days follow the dates).
INSERT INTO events (id, host_user_id, slug, title, currency, time_zone,
  starts_at, ends_at, venue_name) VALUES
  ('bbbbbbbb-0000-4000-8000-0000000000a1', 'aaaaaaaa-0000-4000-8000-0000000000a1',
   'goodie-check', 'Goodies', 'INR', 'Asia/Kolkata', now(), now() + interval '3 hours', 'Hall'),
  ('bbbbbbbb-0000-4000-8000-0000000000a2', 'aaaaaaaa-0000-4000-8000-0000000000a1',
   'goodie-days', 'Goodies days', 'INR', 'Asia/Kolkata', now() - interval '1 day',
   now() + interval '3 hours', 'Hall');
INSERT INTO event_members (event_id, user_id, role, display_name, email, joined_at) VALUES
  ('bbbbbbbb-0000-4000-8000-0000000000a1', 'aaaaaaaa-0000-4000-8000-0000000000a2',
   'volunteer', 'Helper', 'goodie-helper@test.local', now()),
  ('bbbbbbbb-0000-4000-8000-0000000000a2', 'aaaaaaaa-0000-4000-8000-0000000000a2',
   'volunteer', 'Helper', 'goodie-helper@test.local', now());
INSERT INTO ticket_types (id, event_id, name) VALUES
  ('cccccccc-0000-4000-8000-0000000000a1', 'bbbbbbbb-0000-4000-8000-0000000000a1', 'Pass'),
  ('cccccccc-0000-4000-8000-0000000000a2', 'bbbbbbbb-0000-4000-8000-0000000000a1', 'VIP'),
  ('cccccccc-0000-4000-8000-0000000000a3', 'bbbbbbbb-0000-4000-8000-0000000000a2', 'Pass');
-- a1 Asha (Pass, in), a2 Ravi (Pass, not in), a3 Vik (VIP, in),
-- a4 Cara (Pass, cancelled), a5 Dev (event B).
INSERT INTO registrations (id, event_id, ticket_type_id, attendee_name, attendee_email, source) VALUES
  ('dddddddd-0000-4000-8000-0000000000a1', 'bbbbbbbb-0000-4000-8000-0000000000a1',
   'cccccccc-0000-4000-8000-0000000000a1', 'Asha', 'asha@test.local', 'invite'),
  ('dddddddd-0000-4000-8000-0000000000a2', 'bbbbbbbb-0000-4000-8000-0000000000a1',
   'cccccccc-0000-4000-8000-0000000000a1', 'Ravi', 'ravi@test.local', 'invite'),
  ('dddddddd-0000-4000-8000-0000000000a3', 'bbbbbbbb-0000-4000-8000-0000000000a1',
   'cccccccc-0000-4000-8000-0000000000a2', 'Vik', 'vik@test.local', 'invite'),
  ('dddddddd-0000-4000-8000-0000000000a4', 'bbbbbbbb-0000-4000-8000-0000000000a1',
   'cccccccc-0000-4000-8000-0000000000a1', 'Cara', 'cara@test.local', 'invite'),
  ('dddddddd-0000-4000-8000-0000000000a5', 'bbbbbbbb-0000-4000-8000-0000000000a2',
   'cccccccc-0000-4000-8000-0000000000a3', 'Dev', 'dev@test.local', 'invite');
UPDATE registrations SET status = 'cancelled' WHERE id = 'dddddddd-0000-4000-8000-0000000000a4';
INSERT INTO check_ins (registration_id, event_id, method) VALUES
  ('dddddddd-0000-4000-8000-0000000000a1', 'bbbbbbbb-0000-4000-8000-0000000000a1', 'scan'),
  ('dddddddd-0000-4000-8000-0000000000a3', 'bbbbbbbb-0000-4000-8000-0000000000a1', 'scan');
-- Dev was in yesterday only.
INSERT INTO check_ins (registration_id, event_id, event_day_id, method) VALUES
  ('dddddddd-0000-4000-8000-0000000000a5', 'bbbbbbbb-0000-4000-8000-0000000000a2', (SELECT id FROM event_days WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000a2' AND day = (now() AT TIME ZONE 'Asia/Kolkata')::date - 1), 'scan');

-- T-shirt: 2 each, 3 units. Kit: VIP only. Lunch: each day on B.
INSERT INTO event_goodies (id, event_id, name, each_count, stock, all_tickets, position) VALUES
  ('eeeeeeee-0000-4000-8000-0000000000a1', 'bbbbbbbb-0000-4000-8000-0000000000a1', 'T-shirt', 2, 3, true, 0),
  ('eeeeeeee-0000-4000-8000-0000000000a2', 'bbbbbbbb-0000-4000-8000-0000000000a1', 'Kit', 1, NULL, false, 1),
  ('eeeeeeee-0000-4000-8000-0000000000a3', 'bbbbbbbb-0000-4000-8000-0000000000a2', 'Lunch', 1, NULL, true, 0);
UPDATE event_goodies SET each_day = true WHERE id = 'eeeeeeee-0000-4000-8000-0000000000a3';
INSERT INTO event_goodie_tickets (goodie_id, event_id, ticket_type_id) VALUES
  ('eeeeeeee-0000-4000-8000-0000000000a2', 'bbbbbbbb-0000-4000-8000-0000000000a1',
   'cccccccc-0000-4000-8000-0000000000a2');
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

CREATE FUNCTION pg_temp.as_user(who text) RETURNS void
  LANGUAGE sql AS $$
  SELECT set_config('app.user_id', who, true), set_config('app.aal', 'aal2', true),
         set_config('app.has_authenticator', 'true', true);
$$;

-- What handing goodie g to guest r answers: its outcome, or the error.
CREATE FUNCTION pg_temp.give(g text, r text) RETURNS text
  LANGUAGE plpgsql AS $$
DECLARE
  got jsonb;
BEGIN
  got := app.hand_out_goodie(('eeeeeeee-0000-4000-8000-0000000000' || g)::uuid,
    ('dddddddd-0000-4000-8000-0000000000' || r)::uuid, NULL);
  RETURN got ->> 'outcome';
EXCEPTION WHEN OTHERS THEN
  RETURN SQLERRM;
END
$$;

CREATE FUNCTION pg_temp.last_handout(r text) RETURNS bigint
  LANGUAGE sql SECURITY DEFINER AS $$
  SELECT max(id) FROM goodie_handouts
   WHERE registration_id = ('dddddddd-0000-4000-8000-0000000000' || r)::uuid
$$;

GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO app_user;

SET LOCAL ROLE app_user;

-- Someone off the team can't hand out, nor read.
SELECT pg_temp.as_user('aaaaaaaa-0000-4000-8000-0000000000a3');
SELECT pg_temp.expect('a stranger', pg_temp.give('a1', 'a1'), 'not allowed');
SELECT pg_temp.expect('a stranger reads nothing',
  (SELECT count(*)::text FROM event_goodies), '0');

-- The volunteer at the door.
SELECT pg_temp.as_user('aaaaaaaa-0000-4000-8000-0000000000a2');
SELECT pg_temp.expect('the team reads items',
  (SELECT count(*)::text FROM event_goodies WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000a1'), '2');
SELECT pg_temp.expect('not checked in', pg_temp.give('a1', 'a2'), 'not_in');
SELECT pg_temp.expect('cancelled', pg_temp.give('a1', 'a4'), 'not_confirmed');
SELECT pg_temp.expect('another event''s guest', pg_temp.give('a1', 'a5'), 'unknown');
SELECT pg_temp.expect('given', pg_temp.give('a1', 'a1'), 'given');
SELECT pg_temp.expect('a second time',
  (SELECT (app.hand_out_goodie('eeeeeeee-0000-4000-8000-0000000000a1',
     'dddddddd-0000-4000-8000-0000000000a1', NULL) ->> 'outcome')), 'already');
SELECT pg_temp.expect('2 + 2 is past 3', pg_temp.give('a1', 'a3'), 'none_left');
SELECT pg_temp.expect('not this ticket', pg_temp.give('a2', 'a1'), 'not_for_ticket');
SELECT pg_temp.expect('this ticket', pg_temp.give('a2', 'a3'), 'given');

-- Hand-outs and items are written only by functions and organizers.
SELECT pg_temp.expect('no direct hand-out', pg_temp.try($$INSERT INTO goodie_handouts
  (goodie_id, event_id, registration_id, units) VALUES
  ('eeeeeeee-0000-4000-8000-0000000000a1', 'bbbbbbbb-0000-4000-8000-0000000000a1',
   'dddddddd-0000-4000-8000-0000000000a3', 1)$$), 'permission denied for table goodie_handouts');
SELECT pg_temp.expect('no direct undo', pg_temp.try($$UPDATE goodie_handouts SET undone_at = now()$$),
  'permission denied for table goodie_handouts');
SELECT pg_temp.expect('a volunteer adds no items', pg_temp.try($$INSERT INTO event_goodies
  (event_id, name) VALUES ('bbbbbbbb-0000-4000-8000-0000000000a1', 'Cap')$$),
  'new row violates row-level security policy for table "event_goodies"');

-- The giver takes it back within two minutes; then stock is free again.
SELECT pg_temp.expect('undo my own',
  (SELECT app.undo_goodie_handout(pg_temp.last_handout('a1'))::text), 'true');
SELECT pg_temp.expect('undone twice',
  (SELECT app.undo_goodie_handout(pg_temp.last_handout('a1'))::text), 'false');
SELECT pg_temp.expect('stock back', pg_temp.give('a1', 'a3'), 'given');
SELECT pg_temp.expect('given again after undo', pg_temp.give('a1', 'a1'), 'none_left');

-- After two minutes, only an organizer can.
RESET ROLE;
UPDATE goodie_handouts SET given_at = now() - interval '3 minutes'
 WHERE id = pg_temp.last_handout('a3');
SET LOCAL ROLE app_user;
SELECT pg_temp.expect('too late for the giver',
  pg_temp.try(format('SELECT app.undo_goodie_handout(%s)', pg_temp.last_handout('a3'))),
  'not allowed');
SELECT pg_temp.as_user('aaaaaaaa-0000-4000-8000-0000000000a1');
SELECT pg_temp.expect('the organizer can',
  (SELECT app.undo_goodie_handout(pg_temp.last_handout('a3'))::text), 'true');

-- Every hand-out stays, undone ones too, so an item handed out isn't deleted.
SELECT pg_temp.expect('handed out: not deleted',
  (pg_temp.try($$DELETE FROM event_goodies WHERE id = 'eeeeeeee-0000-4000-8000-0000000000a1'$$)
    LIKE '%violates foreign key constraint%')::text, 'true');
SELECT pg_temp.expect('retired', pg_temp.try($$UPDATE event_goodies SET retired_at = now()
  WHERE id = 'eeeeeeee-0000-4000-8000-0000000000a2'$$), 'ok');
SELECT pg_temp.expect('a retired item', pg_temp.give('a2', 'a3'), 'retired');
SELECT pg_temp.expect('names are trimmed and short', (pg_temp.try($$INSERT INTO event_goodies
  (event_id, name) VALUES ('bbbbbbbb-0000-4000-8000-0000000000a1', ' Cap')$$)
    LIKE '%event_goodies_name%')::text, 'true');
SELECT pg_temp.expect('an organizer adds', pg_temp.try($$INSERT INTO event_goodies
  (event_id, name, position) VALUES ('bbbbbbbb-0000-4000-8000-0000000000a1', 'Cap', 2)$$), 'ok');
SELECT pg_temp.expect('never handed out: deleted',
  pg_temp.try($$DELETE FROM event_goodies WHERE name = 'Cap'$$), 'ok');

-- Each day: Dev was in yesterday, not today.
SELECT pg_temp.as_user('aaaaaaaa-0000-4000-8000-0000000000a2');
SELECT pg_temp.expect('in yesterday only', pg_temp.give('a3', 'a5'), 'not_in');
RESET ROLE;
INSERT INTO check_ins (registration_id, event_id, event_day_id, method) VALUES
  ('dddddddd-0000-4000-8000-0000000000a5', 'bbbbbbbb-0000-4000-8000-0000000000a2', (SELECT id FROM event_days WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000a2' AND day = (now() AT TIME ZONE 'Asia/Kolkata')::date), 'scan');
-- Yesterday's lunch, as the function would have written it.
INSERT INTO goodie_handouts (goodie_id, event_id, registration_id, event_day_id, units)
VALUES ('eeeeeeee-0000-4000-8000-0000000000a3', 'bbbbbbbb-0000-4000-8000-0000000000a2',
        'dddddddd-0000-4000-8000-0000000000a5', (SELECT id FROM event_days WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000a2' AND day = (now() AT TIME ZONE 'Asia/Kolkata')::date - 1), 1);
SET LOCAL ROLE app_user;
SELECT pg_temp.expect('today''s lunch', pg_temp.give('a3', 'a5'), 'given');
SELECT pg_temp.expect('one lunch a day', pg_temp.give('a3', 'a5'), 'already');
SELECT pg_temp.expect('one for each day',
  (SELECT count(DISTINCT event_day_id)::text FROM goodie_handouts
    WHERE registration_id = 'dddddddd-0000-4000-8000-0000000000a5'
      AND undone_at IS NULL), '2');

-- A copy keeps the items still in use, with their tickets, and no hand-outs.
SELECT pg_temp.as_user('aaaaaaaa-0000-4000-8000-0000000000a1');
RESET ROLE;
UPDATE event_goodies SET retired_at = NULL WHERE id = 'eeeeeeee-0000-4000-8000-0000000000a2';
SET LOCAL ROLE app_user;
SELECT pg_temp.expect('duplicated', pg_temp.try($$SELECT app.duplicate_event(
  'bbbbbbbb-0000-4000-8000-0000000000a1', 'goodie-check-copy', 'Goodies copy')$$), 'ok');
RESET ROLE;
SELECT pg_temp.expect('the copy''s items',
  (SELECT string_agg(name || ':' || each_count || ':' || coalesce(stock::text, '-') || ':' || all_tickets,
     ',' ORDER BY position)
     FROM event_goodies WHERE event_id = (SELECT id FROM events WHERE slug = 'goodie-check-copy')),
  'T-shirt:2:3:true,Kit:1:-:false');
SELECT pg_temp.expect('the kit''s ticket is the copy''s VIP',
  (SELECT t.name FROM event_goodie_tickets x JOIN ticket_types t ON t.id = x.ticket_type_id
    WHERE x.event_id = (SELECT id FROM events WHERE slug = 'goodie-check-copy')), 'VIP');
SELECT pg_temp.expect('no hand-outs copied',
  (SELECT count(*)::text FROM goodie_handouts
    WHERE event_id = (SELECT id FROM events WHERE slug = 'goodie-check-copy')), '0');

ROLLBACK;
