-- How an invited guest on a paid ticket paid (20261205090000_offline_payment):
-- required with a place on a paid ticket; an amount exactly when paid; none
-- on a free ticket; never on a guest who registered themselves. Written by
-- the host as app_user, through the grants. Rolled back.
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-000000000071', 'offline-host@test.local', 'Host');
INSERT INTO events (id, host_user_id, slug, title, currency) VALUES
  ('bbbbbbbb-0000-4000-8000-000000000071', 'aaaaaaaa-0000-4000-8000-000000000071',
   'offline-pay', 'Offline', 'INR');
-- A paid ticket needs a required phone question every guest sees.
UPDATE form_fields SET required = true
 WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000071' AND kind = 'phone';
INSERT INTO ticket_types (id, event_id, name, price_minor) VALUES
  ('cccccccc-0000-4000-8000-000000000071', 'bbbbbbbb-0000-4000-8000-000000000071', 'Paid', 50000),
  ('cccccccc-0000-4000-8000-000000000072', 'bbbbbbbb-0000-4000-8000-000000000071', 'Free', 0);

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

CREATE FUNCTION pg_temp.invite(ticket text, email text, how text, amount bigint,
  status text DEFAULT 'confirmed') RETURNS text
  LANGUAGE sql AS $$
  SELECT pg_temp.try(format(
    'INSERT INTO registrations (event_id, ticket_type_id, attendee_name,
       attendee_email, status, source, paid_how, paid_amount_minor)
     VALUES (%L, %L, %L, %L, %L, %L, %L, %s)',
    'bbbbbbbb-0000-4000-8000-000000000071', ticket, 'Guest', email, status,
    'invite', how, coalesce(amount::text, 'NULL')))
$$;

GRANT EXECUTE ON FUNCTION pg_temp.try(text), pg_temp.expect(text, text, text),
  pg_temp.invite(text, text, text, bigint, text) TO app_user;

SET LOCAL ROLE app_user;
SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-000000000071', true),
       set_config('app.aal', 'aal2', true);

SELECT pg_temp.expect('paid ticket, nothing said',
  pg_temp.invite('cccccccc-0000-4000-8000-000000000071', 'a@test.local', NULL, NULL),
  'registration: payment not recorded');
SELECT pg_temp.expect('cash with no amount',
  pg_temp.invite('cccccccc-0000-4000-8000-000000000071', 'b@test.local', 'cash', NULL),
  'new row for relation "registrations" violates check constraint "registrations_paid_amount_when"');
SELECT pg_temp.expect('complimentary with an amount',
  pg_temp.invite('cccccccc-0000-4000-8000-000000000071', 'c@test.local', 'complimentary', 100),
  'new row for relation "registrations" violates check constraint "registrations_paid_amount_when"');
SELECT pg_temp.expect('cash, ₹500',
  pg_temp.invite('cccccccc-0000-4000-8000-000000000071', 'd@test.local', 'cash', 50000), 'ok');
SELECT pg_temp.expect('complimentary',
  pg_temp.invite('cccccccc-0000-4000-8000-000000000071', 'e@test.local', 'complimentary', NULL), 'ok');
SELECT pg_temp.expect('waiting list, nothing yet',
  pg_temp.invite('cccccccc-0000-4000-8000-000000000071', 'f@test.local', NULL, NULL, 'waitlisted'), 'ok');
SELECT pg_temp.expect('free ticket, what was sent is dropped',
  pg_temp.invite('cccccccc-0000-4000-8000-000000000072', 'g@test.local', 'cash', 100), 'ok');

-- Moved from the free ticket onto the paid one: it must be said.
SELECT pg_temp.expect('moved onto paid, nothing said',
  pg_temp.try($q$UPDATE registrations SET ticket_type_id = 'cccccccc-0000-4000-8000-000000000071'
    WHERE attendee_email = 'g@test.local'$q$),
  'registration: payment not recorded');
SELECT pg_temp.expect('moved onto paid, upi ₹450',
  pg_temp.try($q$UPDATE registrations SET ticket_type_id = 'cccccccc-0000-4000-8000-000000000071',
    paid_how = 'upi', paid_amount_minor = 45000 WHERE attendee_email = 'g@test.local'$q$), 'ok');

RESET ROLE;

SELECT pg_temp.expect('what was stored',
  (SELECT string_agg(format('%s:%s:%s', attendee_email, coalesce(paid_how, '-'),
     coalesce(paid_amount_minor::text, '-')), ',' ORDER BY attendee_email)
     FROM registrations WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000071'),
  'd@test.local:cash:50000,e@test.local:complimentary:-,f@test.local:-:-,g@test.local:upi:45000');
-- Never on a guest who registered themselves.
SELECT pg_temp.expect('self-registered',
  pg_temp.try($q$INSERT INTO registrations (event_id, ticket_type_id, attendee_name,
    attendee_email, source, paid_how) VALUES ('bbbbbbbb-0000-4000-8000-000000000071',
    'cccccccc-0000-4000-8000-000000000072', 'Self', 'h@test.local', 'self', 'complimentary')$q$),
  'new row for relation "registrations" violates check constraint "registrations_paid_how_source"');

ROLLBACK;
