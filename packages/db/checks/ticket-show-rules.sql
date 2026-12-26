-- Ticket show rules, enforced (20270101100000_ticket_show_rules): a release
-- can't be registered for until the ticket it waits for has sold its places
-- or closed; an answer-rule ticket only with an answer it is for, free or
-- paid; no answer opens no answer-rule ticket. Rolled back.
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-0000000000e1', 'show-host@test.local', 'Host');
INSERT INTO events (id, host_user_id, slug, title, currency, time_zone,
  starts_at, ends_at, venue_name, registration_opens_at) VALUES
  ('bbbbbbbb-0000-4000-8000-0000000000e1', 'aaaaaaaa-0000-4000-8000-0000000000e1',
   'show-rules', 'Show rules', 'INR', 'Asia/Kolkata', now() + interval '7 days',
   now() + interval '7 days 3 hours', 'Hall', now() - interval '2 days');
UPDATE form_fields SET required = true
 WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000e1' AND kind = 'phone';
INSERT INTO form_fields (id, event_id, kind, label, position, settings) VALUES
  ('eeeeeeee-0000-4000-8000-0000000000e1', 'bbbbbbbb-0000-4000-8000-0000000000e1',
   'radio', 'Profession', 10,
   '{"options":[{"id":"student","label":"Student"},{"id":"pro","label":"Professional"}]}');
INSERT INTO ticket_types (id, event_id, name, price_minor, capacity, position) VALUES
  -- One place; the second batch waits for it.
  ('cccccccc-0000-4000-8000-0000000000e1', 'bbbbbbbb-0000-4000-8000-0000000000e1',
   'First batch', 0, 1, 0),
  ('cccccccc-0000-4000-8000-0000000000e2', 'bbbbbbbb-0000-4000-8000-0000000000e1',
   'Second batch', 0, NULL, 1),
  -- For students, free; for everyone else, ₹500.
  ('cccccccc-0000-4000-8000-0000000000e3', 'bbbbbbbb-0000-4000-8000-0000000000e1',
   'Student', 0, NULL, 2),
  ('cccccccc-0000-4000-8000-0000000000e4', 'bbbbbbbb-0000-4000-8000-0000000000e1',
   'Regular', 50000, NULL, 3);
UPDATE ticket_types SET show_after_ticket_id = 'cccccccc-0000-4000-8000-0000000000e1'
 WHERE id = 'cccccccc-0000-4000-8000-0000000000e2';
UPDATE ticket_types SET show_if_field_id = 'eeeeeeee-0000-4000-8000-0000000000e1',
  show_if_op = 'any_of', show_if_values = '{student}'
 WHERE id = 'cccccccc-0000-4000-8000-0000000000e3';
UPDATE ticket_types SET show_if_field_id = 'eeeeeeee-0000-4000-8000-0000000000e1',
  show_if_op = 'none_of', show_if_values = '{student}'
 WHERE id = 'cccccccc-0000-4000-8000-0000000000e4';
UPDATE events SET status = 'published' WHERE id = 'bbbbbbbb-0000-4000-8000-0000000000e1';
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

-- Name, email and phone, and the profession when one is given.
CREATE FUNCTION pg_temp.answers(email text, profession text) RETURNS jsonb
  LANGUAGE sql AS $$
  SELECT jsonb_agg(jsonb_build_object('field_id', f.id, 'value',
           CASE WHEN f.core = 'name' THEN to_jsonb('Guest'::text)
                WHEN f.core = 'email' THEN to_jsonb(email)
                WHEN f.kind = 'phone' THEN to_jsonb('+919876543210'::text)
                ELSE to_jsonb(profession) END,
           'other_text', NULL))
    FROM form_fields f
   WHERE f.event_id = 'bbbbbbbb-0000-4000-8000-0000000000e1' AND f.archived_at IS NULL
     AND (f.core IN ('name', 'email') OR f.kind = 'phone'
          OR (f.kind = 'radio' AND profession IS NOT NULL))
$$;

CREATE FUNCTION pg_temp.book(ticket text, email text, profession text DEFAULT NULL)
  RETURNS text
  LANGUAGE sql AS $$
  SELECT pg_temp.try(format(
    'SELECT * FROM app.register_self(%L, %L, %L, %L, %L::jsonb, false, 1, NULL)',
    'bbbbbbbb-0000-4000-8000-0000000000e1', 'cccccccc-0000-4000-8000-0000000000' || ticket,
    'Guest', email, pg_temp.answers(email, profession)))
$$;

CREATE FUNCTION pg_temp.buy(ticket text, email text, profession text DEFAULT NULL)
  RETURNS text
  LANGUAGE sql AS $$
  SELECT pg_temp.try(format(
    'SELECT * FROM app.begin_checkout(%L, %L, %L, %L, %L::jsonb, 1, NULL)',
    'bbbbbbbb-0000-4000-8000-0000000000e1', 'cccccccc-0000-4000-8000-0000000000' || ticket,
    'Guest', email, pg_temp.answers(email, profession)))
$$;

GRANT EXECUTE ON FUNCTION pg_temp.try(text), pg_temp.expect(text, text, text),
  pg_temp.answers(text, text), pg_temp.book(text, text, text),
  pg_temp.buy(text, text, text) TO app_user;
GRANT SELECT ON form_fields TO app_user;

SET LOCAL ROLE app_user;

-- A release.
SELECT pg_temp.expect('second batch before the first sells out',
  pg_temp.book('e2', 'early@test.local'), 'registration: ticket not released');
SELECT pg_temp.expect('the first batch', pg_temp.book('e1', 'one@test.local'), 'ok');
SELECT pg_temp.expect('second batch once the first is sold out',
  pg_temp.book('e2', 'two@test.local'), 'ok');

RESET ROLE;
UPDATE ticket_types SET capacity = 10 WHERE id = 'cccccccc-0000-4000-8000-0000000000e1';
SET LOCAL ROLE app_user;
SELECT pg_temp.expect('places added to the first: the second waits again',
  pg_temp.book('e2', 'three@test.local'), 'registration: ticket not released');

RESET ROLE;
UPDATE ticket_types SET closed_at = now() WHERE id = 'cccccccc-0000-4000-8000-0000000000e1';
SET LOCAL ROLE app_user;
SELECT pg_temp.expect('second batch once the first is closed',
  pg_temp.book('e2', 'three@test.local'), 'ok');

-- Answer rules, free.
SELECT pg_temp.expect('student ticket, no answer',
  pg_temp.book('e3', 's1@test.local'), 'registration: ticket not for answer');
SELECT pg_temp.expect('student ticket, another answer',
  pg_temp.book('e3', 's1@test.local', 'pro'), 'registration: ticket not for answer');
SELECT pg_temp.expect('student ticket, student',
  pg_temp.book('e3', 's1@test.local', 'student'), 'ok');

-- And paid, at checkout.
SELECT pg_temp.expect('regular ticket, no answer',
  pg_temp.buy('e4', 'r1@test.local'), 'registration: ticket not for answer');
SELECT pg_temp.expect('regular ticket, student',
  pg_temp.buy('e4', 'r1@test.local', 'student'), 'registration: ticket not for answer');
SELECT pg_temp.expect('regular ticket, professional',
  pg_temp.buy('e4', 'r1@test.local', 'pro'), 'ok');

RESET ROLE;
ROLLBACK;
