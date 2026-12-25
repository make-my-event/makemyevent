-- Feedback: who may answer, what is kept, and what organizers see. Rolled back.
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-000000000401', 'host@feedback.local', 'Host'),
  ('aaaaaaaa-0000-4000-8000-000000000402', 'helper@feedback.local', 'Helper'),
  ('aaaaaaaa-0000-4000-8000-000000000403', 'stranger@feedback.local', 'Stranger');
INSERT INTO events (id, host_user_id, slug, title) VALUES
  ('bbbbbbbb-0000-4000-8000-000000000401', 'aaaaaaaa-0000-4000-8000-000000000401', 'feedback-check', 'Feedback'),
  ('bbbbbbbb-0000-4000-8000-000000000402', 'aaaaaaaa-0000-4000-8000-000000000403', 'feedback-other', 'Other');
INSERT INTO event_members (event_id, user_id, role, display_name, email, joined_at) VALUES
  ('bbbbbbbb-0000-4000-8000-000000000401', 'aaaaaaaa-0000-4000-8000-000000000402', 'volunteer', 'Helper', 'helper@feedback.local', now());
INSERT INTO ticket_types (id, event_id, name) VALUES
  ('dddddddd-0000-4000-8000-000000000401', 'bbbbbbbb-0000-4000-8000-000000000401', 'Pass');
-- 1 Asha: asked, checked in. 2 Ravi: not checked in, never asked.
-- 3 Meera: checked in, her email went without the question.
-- 4 Dev: asked 31 days ago. 5 Kiran: asked, will rate without a comment.
INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-000000000404', 'kiran@feedback.local', 'Kiran');
INSERT INTO registrations (id, event_id, ticket_type_id, attendee_name, attendee_email) VALUES
  ('cccccccc-0000-4000-8000-000000000401', 'bbbbbbbb-0000-4000-8000-000000000401', 'dddddddd-0000-4000-8000-000000000401', 'Asha', 'asha@feedback.local'),
  ('cccccccc-0000-4000-8000-000000000402', 'bbbbbbbb-0000-4000-8000-000000000401', 'dddddddd-0000-4000-8000-000000000401', 'Ravi', 'ravi@feedback.local'),
  ('cccccccc-0000-4000-8000-000000000403', 'bbbbbbbb-0000-4000-8000-000000000401', 'dddddddd-0000-4000-8000-000000000401', 'Meera', 'meera@feedback.local'),
  ('cccccccc-0000-4000-8000-000000000404', 'bbbbbbbb-0000-4000-8000-000000000401', 'dddddddd-0000-4000-8000-000000000401', 'Dev', 'dev@feedback.local'),
  ('cccccccc-0000-4000-8000-000000000405', 'bbbbbbbb-0000-4000-8000-000000000401', 'dddddddd-0000-4000-8000-000000000401', 'Kiran', 'kiran@feedback.local');
INSERT INTO check_ins (registration_id, event_id)
  SELECT id, event_id FROM registrations
   WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000401'
     AND attendee_name <> 'Ravi';
INSERT INTO post_event_emails (id, event_id, kind, subject, content, ask_rating) VALUES
  ('eeeeeeee-0000-4000-8000-000000000401', 'bbbbbbbb-0000-4000-8000-000000000401', 'thank_you',
   'Thanks for coming', '{"heading":"Thanks","paragraphs":[[{"text":"Hi"}]],"button":null,"signoff":"Team"}', true);
INSERT INTO post_event_email_sends (email_id, event_id, registration_id, address, sent_at, with_rating) VALUES
  ('eeeeeeee-0000-4000-8000-000000000401', 'bbbbbbbb-0000-4000-8000-000000000401', 'cccccccc-0000-4000-8000-000000000401', 'asha@feedback.local', now(), true),
  ('eeeeeeee-0000-4000-8000-000000000401', 'bbbbbbbb-0000-4000-8000-000000000401', 'cccccccc-0000-4000-8000-000000000403', 'meera@feedback.local', now(), false),
  ('eeeeeeee-0000-4000-8000-000000000401', 'bbbbbbbb-0000-4000-8000-000000000401', 'cccccccc-0000-4000-8000-000000000404', 'dev@feedback.local', now() - interval '31 days', true),
  ('eeeeeeee-0000-4000-8000-000000000401', 'bbbbbbbb-0000-4000-8000-000000000401', 'cccccccc-0000-4000-8000-000000000405', 'kiran@feedback.local', now(), true);

CREATE FUNCTION pg_temp.try(statement text) RETURNS text
  LANGUAGE plpgsql AS $$
DECLARE
  state text;
BEGIN
  EXECUTE statement;
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS state = RETURNED_SQLSTATE;
  RETURN state;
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

CREATE FUNCTION pg_temp.save(reg text, rating int, comment text DEFAULT NULL,
    event text DEFAULT 'bbbbbbbb-0000-4000-8000-000000000401') RETURNS text
  LANGUAGE plpgsql AS $$
DECLARE
  saved boolean;
BEGIN
  saved := app.save_event_feedback(event::uuid, reg::uuid, rating::smallint, comment);
  RETURN saved::text;
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE;
END
$$;

-- ---- The switch -----------------------------------------------------------

SELECT pg_temp.expect('only the thank-you asks for a rating',
  pg_temp.try($q$INSERT INTO post_event_emails (event_id, kind, subject, content, ask_rating)
    VALUES ('bbbbbbbb-0000-4000-8000-000000000401', 'missed', 'Sorry',
      '{"heading":"Sorry","paragraphs":[[{"text":"Hi"}]],"button":null,"signoff":"Team"}', true)$q$),
  '23514');

-- ---- A guest, through their signed link (no one signed in) ---------------

SELECT set_config('app.user_id', '', true);
SET LOCAL ROLE app_user;

SELECT pg_temp.expect('the form knows the guest',
  (SELECT guest_name || ' ' || asked || ' ' || open
     FROM app.feedback_form('bbbbbbbb-0000-4000-8000-000000000401', 'cccccccc-0000-4000-8000-000000000401')),
  'Asha true true');
SELECT pg_temp.expect('a rating with a comment',
  pg_temp.save('cccccccc-0000-4000-8000-000000000401', 4, E'  Loved the talks.\nMore chai.  '), 'true');
SELECT pg_temp.expect('changing it keeps one answer',
  pg_temp.save('cccccccc-0000-4000-8000-000000000401', 5, '  Loved the talks.  '), 'true');
SELECT pg_temp.expect('the form shows the answer, trimmed',
  (SELECT rating || ' ' || comment
     FROM app.feedback_form('bbbbbbbb-0000-4000-8000-000000000401', 'cccccccc-0000-4000-8000-000000000401')),
  '5 Loved the talks.');
SELECT pg_temp.expect('a rating alone',
  pg_temp.save('cccccccc-0000-4000-8000-000000000405', 3, '   '), 'true');
SELECT pg_temp.expect('not checked in, never asked',
  pg_temp.save('cccccccc-0000-4000-8000-000000000402', 1), 'false');
SELECT pg_temp.expect('asked without the question',
  pg_temp.save('cccccccc-0000-4000-8000-000000000403', 1), 'false');
SELECT pg_temp.expect('asked more than 30 days ago',
  pg_temp.save('cccccccc-0000-4000-8000-000000000404', 1), 'false');
SELECT pg_temp.expect('the form says it has closed',
  (SELECT asked || ' ' || open
     FROM app.feedback_form('bbbbbbbb-0000-4000-8000-000000000401', 'cccccccc-0000-4000-8000-000000000404')),
  'true false');
SELECT pg_temp.expect('a link naming another event',
  pg_temp.save('cccccccc-0000-4000-8000-000000000401', 1, NULL, 'bbbbbbbb-0000-4000-8000-000000000402'), 'false');
SELECT pg_temp.expect('no form for another event',
  (SELECT count(*)::text FROM app.feedback_form('bbbbbbbb-0000-4000-8000-000000000402', 'cccccccc-0000-4000-8000-000000000401')),
  '0');
SELECT pg_temp.expect('a rating above 5',
  pg_temp.save('cccccccc-0000-4000-8000-000000000401', 6), '23514');
SELECT pg_temp.expect('a rating of 0',
  pg_temp.save('cccccccc-0000-4000-8000-000000000401', 0), '23514');
SELECT pg_temp.expect('a comment over 1000 characters',
  pg_temp.save('cccccccc-0000-4000-8000-000000000401', 4, repeat('a', 1001)), '23514');
SELECT pg_temp.expect('a control character',
  pg_temp.save('cccccccc-0000-4000-8000-000000000401', 4, E'bad\x07'), '23514');
SELECT pg_temp.expect('the table itself is closed',
  pg_temp.try('SELECT 1 FROM event_feedback'), '42501');
SELECT pg_temp.expect('no writing past the function',
  pg_temp.try($q$INSERT INTO event_feedback (registration_id, event_id, rating)
    VALUES ('cccccccc-0000-4000-8000-000000000402', 'bbbbbbbb-0000-4000-8000-000000000401', 5)$q$),
  '42501');
SELECT pg_temp.expect('no totals without managing the event',
  (SELECT count(*)::text FROM app.event_feedback_totals('bbbbbbbb-0000-4000-8000-000000000401')), '0');

-- ---- The organizer --------------------------------------------------------

SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-000000000401', true),
       set_config('app.aal', 'aal2', true);

SELECT pg_temp.expect('the totals',
  (SELECT concat_ws(' ', asked, r1, r2, r3, r4, r5, comments)
     FROM app.event_feedback_totals('bbbbbbbb-0000-4000-8000-000000000401')),
  '3 0 0 1 0 1 1');
SELECT pg_temp.expect('a comment carries the name; a bare rating does not appear',
  (SELECT string_agg(guest_name || ':' || rating, ',')
     FROM app.event_feedback_comments('bbbbbbbb-0000-4000-8000-000000000401')),
  'Asha:5');
SELECT pg_temp.expect('the CSV has every answer, names only beside comments',
  (SELECT string_agg(coalesce(guest_name, '-') || ':' || rating, ',' ORDER BY rating)
     FROM app.event_feedback_answers('bbbbbbbb-0000-4000-8000-000000000401')),
  '-:3,Asha:5');
SELECT pg_temp.expect('after the last one shown, by time and id',
  (SELECT count(*)::text FROM app.event_feedback_comments('bbbbbbbb-0000-4000-8000-000000000401',
     (SELECT updated_at FROM app.event_feedback_comments('bbbbbbbb-0000-4000-8000-000000000401')),
     (SELECT id FROM app.event_feedback_comments('bbbbbbbb-0000-4000-8000-000000000401')))),
  '0');
SELECT pg_temp.expect('older than the last one shown',
  (SELECT count(*)::text FROM app.event_feedback_comments('bbbbbbbb-0000-4000-8000-000000000401', now() - interval '1 day')),
  '0');
SELECT pg_temp.expect('the organizer turns the question off',
  pg_temp.try($q$UPDATE post_event_emails SET ask_rating = false
    WHERE id = 'eeeeeeee-0000-4000-8000-000000000401'$q$), 'ok');
SELECT pg_temp.expect('and that is stamped as an edit',
  (SELECT updated_by_id::text FROM post_event_emails WHERE id = 'eeeeeeee-0000-4000-8000-000000000401'),
  'aaaaaaaa-0000-4000-8000-000000000401');
SELECT pg_temp.expect('the organizer cannot read the table either',
  pg_temp.try('SELECT 1 FROM event_feedback'), '42501');

-- ---- A guest signed in, on My tickets ------------------------------------

RESET ROLE;
UPDATE registrations SET user_id = 'aaaaaaaa-0000-4000-8000-000000000404'
 WHERE id IN ('cccccccc-0000-4000-8000-000000000405', 'cccccccc-0000-4000-8000-000000000404');
SET LOCAL ROLE app_user;
SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-000000000404', true);
SELECT pg_temp.expect('their open ask, and that they rated; not the closed one',
  (SELECT string_agg(registration_id || ':' || rated, ',')
     FROM app.my_feedback_asks()),
  'cccccccc-0000-4000-8000-000000000405:true');
SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-000000000401', true);
SELECT pg_temp.expect('nobody else''s',
  (SELECT count(*)::text FROM app.my_feedback_asks()), '0');

-- ---- A volunteer, and someone else's event's host -------------------------

SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-000000000402', true);
SELECT pg_temp.expect('a volunteer sees no totals',
  (SELECT count(*)::text FROM app.event_feedback_totals('bbbbbbbb-0000-4000-8000-000000000401')), '0');
SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-000000000403', true);
SELECT pg_temp.expect('another host gets no CSV rows',
  (SELECT count(*)::text FROM app.event_feedback_answers('bbbbbbbb-0000-4000-8000-000000000401')), '0');
SELECT pg_temp.expect('another host sees no comments',
  (SELECT count(*)::text FROM app.event_feedback_comments('bbbbbbbb-0000-4000-8000-000000000401')), '0');

-- ---- The sending job marks which emails asked ------------------------------

RESET ROLE;
SET LOCAL ROLE app_event_mail;
SELECT pg_temp.expect('the job reads the switch',
  pg_temp.try('SELECT ask_rating FROM post_event_emails'), 'ok');
SELECT pg_temp.expect('the job marks a send as asking',
  pg_temp.try($q$UPDATE post_event_email_sends SET with_rating = true
    WHERE registration_id = 'cccccccc-0000-4000-8000-000000000403'$q$), 'ok');
SELECT pg_temp.expect('the job cannot read the answers',
  pg_temp.try('SELECT 1 FROM event_feedback'), '42501');

-- ---- Deleting a registration takes its answer ------------------------------

RESET ROLE;
DELETE FROM registrations WHERE id = 'cccccccc-0000-4000-8000-000000000401';
SELECT pg_temp.expect('the answer went with it',
  (SELECT count(*)::text FROM event_feedback WHERE registration_id = 'cccccccc-0000-4000-8000-000000000401'), '0');

ROLLBACK;
