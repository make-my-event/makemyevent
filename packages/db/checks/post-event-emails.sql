-- The rules every post-event email is held to, whoever writes it. Rolled back.
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-000000000301', 'host@mails.local', 'Host'),
  ('aaaaaaaa-0000-4000-8000-000000000302', 'helper@mails.local', 'Helper'),
  ('aaaaaaaa-0000-4000-8000-000000000303', 'stranger@mails.local', 'Stranger');
INSERT INTO events (id, host_user_id, slug, title) VALUES
  ('bbbbbbbb-0000-4000-8000-000000000301', 'aaaaaaaa-0000-4000-8000-000000000301', 'mails-check', 'Mails'),
  ('bbbbbbbb-0000-4000-8000-000000000302', 'aaaaaaaa-0000-4000-8000-000000000303', 'mails-other', 'Other');
INSERT INTO event_members (event_id, user_id, role, display_name, email, joined_at) VALUES
  ('bbbbbbbb-0000-4000-8000-000000000301', 'aaaaaaaa-0000-4000-8000-000000000302', 'volunteer', 'Helper', 'helper@mails.local', now());
INSERT INTO ticket_types (id, event_id, name) VALUES
  ('dddddddd-0000-4000-8000-000000000301', 'bbbbbbbb-0000-4000-8000-000000000301', 'Pass');
INSERT INTO registrations (id, event_id, ticket_type_id, attendee_name, attendee_email) VALUES
  ('cccccccc-0000-4000-8000-000000000301', 'bbbbbbbb-0000-4000-8000-000000000301',
   'dddddddd-0000-4000-8000-000000000301', 'Asha', 'asha@mails.local');

-- The statement's error hint (or its code), or ok.
CREATE FUNCTION pg_temp.try(statement text) RETURNS text
  LANGUAGE plpgsql AS $$
DECLARE
  hint text;
  state text;
BEGIN
  EXECUTE statement;
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS hint = PG_EXCEPTION_HINT, state = RETURNED_SQLSTATE;
  RETURN coalesce(nullif(hint, ''), state);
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

-- The ready-made thank-you, with `content` changed by a jsonb patch.
CREATE FUNCTION pg_temp.content(patch text DEFAULT '{}') RETURNS text
  LANGUAGE sql AS $$
    SELECT ('{"heading":"Thanks for coming, {guest_name}!",
              "paragraphs":[[{"text":"It was great to have you at "},{"text":"{event_title}","bold":true},{"text":".\nSee you soon."}],
                            [{"text":"Photos","href":"https://photos.example.com/a?b=1"}]],
              "button":{"label":"See the photos","url":"https://photos.example.com"},
              "signoff":"Team {hosted_by}"}'::jsonb || patch::jsonb)::text
  $$;

CREATE FUNCTION pg_temp.add(event text, kind text, content text,
    subject text DEFAULT 'Thanks for coming to {event_title}') RETURNS text
  LANGUAGE sql AS $$
    SELECT pg_temp.try(format(
      'INSERT INTO post_event_emails (event_id, kind, subject, content) VALUES (%L, %L, %L, %L)',
      event, kind, subject, content))
  $$;

GRANT EXECUTE ON FUNCTION pg_temp.content(text) TO app_user;

-- ---- The organizer --------------------------------------------------------

SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-000000000301', true),
       set_config('app.aal', 'aal2', true);
SET LOCAL ROLE app_user;

SELECT pg_temp.expect('the ready-made email',
  pg_temp.add('bbbbbbbb-0000-4000-8000-000000000301', 'thank_you', pg_temp.content()), 'ok');
SELECT pg_temp.expect('one of each kind per event',
  pg_temp.add('bbbbbbbb-0000-4000-8000-000000000301', 'thank_you', pg_temp.content()), '23505');
SELECT pg_temp.expect('a sorry email beside it',
  pg_temp.add('bbbbbbbb-0000-4000-8000-000000000301', 'missed', pg_temp.content()), 'ok');
SELECT pg_temp.expect('an unknown kind',
  pg_temp.add('bbbbbbbb-0000-4000-8000-000000000301', 'promo', pg_temp.content()), '23514');
SELECT pg_temp.expect('the database stamps who made it',
  (SELECT created_by_id::text FROM post_event_emails WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000301' AND kind = 'thank_you'),
  'aaaaaaaa-0000-4000-8000-000000000301');

SELECT pg_temp.expect('an email isn''t deleted, only turned off',
  pg_temp.try($$DELETE FROM post_event_emails WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000301' AND kind = 'missed'$$), '42501');

-- What the words can't hold, each tried on the free 'missed' slot.
RESET ROLE;
DELETE FROM post_event_emails WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000301' AND kind = 'missed';
SET LOCAL ROLE app_user;
CREATE TEMP TABLE bad (what text, patch text, subject text);
INSERT INTO bad VALUES
  ('an unknown fill-in', '{"heading":"Hi {password}"}', NULL),
  ('an unknown fill-in in the subject', '{}', 'Hi {email}'),
  ('an HTML field', '{"html":"<b>x</b>"}', NULL),
  ('a javascript link', '{"paragraphs":[[{"text":"x","href":"javascript:alert(1)"}]]}', NULL),
  ('an http button', '{"button":{"label":"Go","url":"http://x.com"}}', NULL),
  ('a button without a label', '{"button":{"label":" ","url":"https://x.com"}}', NULL),
  ('a button with more', '{"button":{"label":"Go","url":"https://x.com","style":"red"}}', NULL),
  ('a run with more', '{"paragraphs":[[{"text":"x","colour":"#f00"}]]}', NULL),
  ('bold that is not true', '{"paragraphs":[[{"text":"x","bold":"yes"}]]}', NULL),
  ('an empty run', '{"paragraphs":[[{"text":""}]]}', NULL),
  ('no paragraphs', '{"paragraphs":[]}', NULL),
  ('a line break in the heading', '{"heading":"a\nb"}', NULL),
  ('a control character', '{"signoff":"a\u0007b"}', NULL),
  ('a heading too long', format('{"heading":"%s"}', repeat('x', 121)), NULL),
  ('too many words', format('{"paragraphs":[[{"text":"%1$s"}],[{"text":"%1$s"}],[{"text":"%1$s"}],[{"text":"%1$s"}],[{"text":"%1$s"}]]}', repeat('x', 1000)), NULL),
  ('a missing key', '{"signoff":null}', NULL),
  ('an empty subject', '{}', '');
GRANT SELECT ON bad TO app_user;

DO $$
DECLARE
  b record;
BEGIN
  FOR b IN SELECT * FROM bad LOOP
    PERFORM pg_temp.expect(b.what,
      pg_temp.add('bbbbbbbb-0000-4000-8000-000000000301', 'missed',
        pg_temp.content(b.patch), coalesce(b.subject, 'Sorry')),
      '23514');
  END LOOP;
END
$$;

SELECT pg_temp.expect('the organizer sets a time',
  pg_temp.try($$UPDATE post_event_emails SET send_at = now() + interval '1 day'
                WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000301' AND kind = 'thank_you'$$), 'ok');
SELECT pg_temp.expect('but never marks it sent',
  pg_temp.try($$UPDATE post_event_emails SET first_sent_at = now()$$), '42501');
SELECT pg_temp.expect('nor writes who got it',
  pg_temp.try($$INSERT INTO post_event_email_sends (email_id, event_id, registration_id, address)
    SELECT id, event_id, 'cccccccc-0000-4000-8000-000000000301', 'a@b.c'
      FROM post_event_emails WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000301' AND kind = 'thank_you'$$), '42501');
SELECT pg_temp.expect('nor unsubscribes anyone by hand',
  pg_temp.try($$INSERT INTO event_email_optouts (event_id, address)
    VALUES ('bbbbbbbb-0000-4000-8000-000000000301', 'x@y.z')$$), '42501');
SELECT pg_temp.expect('nor writes another event''s email',
  pg_temp.add('bbbbbbbb-0000-4000-8000-000000000302', 'thank_you', pg_temp.content()), '42501');

-- At the first sign-in step only, nothing.
SELECT set_config('app.aal', 'aal1', true);
SELECT pg_temp.expect('first step sees none',
  (SELECT count(*)::text FROM post_event_emails), '0');

-- A volunteer and a stranger see none and change none.
SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-000000000302', true),
       set_config('app.aal', 'aal2', true);
SELECT pg_temp.expect('a volunteer sees none',
  (SELECT count(*)::text FROM post_event_emails), '0');
SELECT pg_temp.expect('a volunteer adds none',
  pg_temp.add('bbbbbbbb-0000-4000-8000-000000000301', 'missed', pg_temp.content()), '42501');
SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-000000000303', true);
SELECT pg_temp.expect('a stranger sees none',
  (SELECT count(*)::text FROM post_event_emails), '0');

-- The unsubscribe link: anyone, once the app has checked the signature.
SELECT set_config('app.user_id', '', true);
SELECT app.event_email_optout('bbbbbbbb-0000-4000-8000-000000000301', '  Asha@Mails.LOCAL ');
SELECT app.event_email_optout('bbbbbbbb-0000-4000-8000-000000000301', 'asha@mails.local');
RESET ROLE;
SELECT pg_temp.expect('kept once, in lower case',
  (SELECT string_agg(address, ',') FROM event_email_optouts
    WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000301'), 'asha@mails.local');

-- ---- The job --------------------------------------------------------------

SET LOCAL ROLE app_event_mail;
SELECT pg_temp.expect('the job writes who got it',
  pg_temp.try($$INSERT INTO post_event_email_sends (email_id, event_id, registration_id, address)
    SELECT id, event_id, 'cccccccc-0000-4000-8000-000000000301', 'asha@mails.local'
      FROM post_event_emails WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000301' AND kind = 'thank_you'$$), 'ok');
SELECT pg_temp.expect('once per guest',
  pg_temp.try($$INSERT INTO post_event_email_sends (email_id, event_id, registration_id, address)
    SELECT id, event_id, 'cccccccc-0000-4000-8000-000000000301', 'asha@mails.local'
      FROM post_event_emails WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000301' AND kind = 'thank_you'$$), '23505');
SELECT pg_temp.expect('the job reads what is left to send, as lib/post-event-mail.ts does',
  pg_temp.try($$SELECT s.id, s.address, s.attempts, r.attendee_name
    FROM post_event_email_sends s
    JOIN registrations r ON r.id = s.registration_id AND r.event_id = s.event_id
    WHERE s.sent_at IS NULL AND s.attempts < 3
      AND NOT EXISTS (SELECT 1 FROM event_email_optouts o
        WHERE o.event_id = s.event_id AND o.address = lower(btrim(s.address)))$$), 'ok');
SELECT pg_temp.expect('and marks one sent',
  pg_temp.try($$UPDATE post_event_email_sends
    SET sent_at = now(), attempts = 1, email_state = 'sent'
    WHERE sent_at IS NULL AND event_id = 'bbbbbbbb-0000-4000-8000-000000000301'$$), 'ok');
SELECT pg_temp.expect('a guest given a send row again gets none: ON CONFLICT, as the job adds late check-ins',
  pg_temp.try($$INSERT INTO post_event_email_sends (email_id, event_id, registration_id, address)
    SELECT id, event_id, 'cccccccc-0000-4000-8000-000000000301', 'asha@mails.local'
      FROM post_event_emails WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000301' AND kind = 'thank_you'
    ON CONFLICT DO NOTHING$$), 'ok');
SELECT pg_temp.expect('the job marks it sent',
  pg_temp.try($$UPDATE post_event_emails SET first_sent_at = now() WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000301' AND kind = 'thank_you'$$), 'ok');
SELECT pg_temp.expect('but never edits the words',
  pg_temp.try($$UPDATE post_event_emails SET subject = 'Buy now'$$), '42501');
RESET ROLE;
SELECT pg_temp.expect('marking it sent is not an edit',
  (SELECT updated_by_id::text FROM post_event_emails WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000301' AND kind = 'thank_you'),
  'aaaaaaaa-0000-4000-8000-000000000301');

-- Resend's reports: a bounce is the last word.
SELECT id AS send_id FROM post_event_email_sends \gset
SET LOCAL ROLE app_mail_reports;
SELECT app.record_post_event_mail(:'send_id', 'bounced');
SELECT app.record_post_event_mail(:'send_id', 'delivered');
RESET ROLE;
SELECT pg_temp.expect('delivered never undoes a bounce',
  (SELECT email_state FROM post_event_email_sends), 'bounced');

ROLLBACK;
