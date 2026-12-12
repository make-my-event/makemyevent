-- A ticket's own dates (20261218090000_ticket_availability): registering
-- for it is refused before "Available from" and from "Available until" on,
-- by the database's clock, and a window ending before it starts can't be
-- stored. Rolled back.
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-0000000000a1', 'avail-host@test.local', 'Host');
INSERT INTO events (id, host_user_id, slug, title, currency, time_zone,
  starts_at, ends_at, venue_name, registration_opens_at) VALUES
  ('bbbbbbbb-0000-4000-8000-0000000000a1', 'aaaaaaaa-0000-4000-8000-0000000000a1',
   'ticket-availability', 'Availability', 'INR', 'Asia/Kolkata',
   now() + interval '7 days', now() + interval '7 days 3 hours', 'Hall',
   now() - interval '2 days');
INSERT INTO ticket_types (id, event_id, name, available_from, available_until) VALUES
  -- Not yet: from tomorrow.
  ('cccccccc-0000-4000-8000-0000000000a1', 'bbbbbbbb-0000-4000-8000-0000000000a1',
   'Later', now() + interval '1 day', NULL),
  -- Over: until an hour ago.
  ('cccccccc-0000-4000-8000-0000000000a2', 'bbbbbbbb-0000-4000-8000-0000000000a1',
   'Early bird', NULL, now() - interval '1 hour'),
  -- Now: from yesterday until tomorrow.
  ('cccccccc-0000-4000-8000-0000000000a3', 'bbbbbbbb-0000-4000-8000-0000000000a1',
   'Now', now() - interval '1 day', now() + interval '1 day');
UPDATE events SET status = 'published' WHERE id = 'bbbbbbbb-0000-4000-8000-0000000000a1';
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

CREATE FUNCTION pg_temp.register(ticket text, email text) RETURNS text
  LANGUAGE sql AS $$
  SELECT pg_temp.try(format(
    'SELECT * FROM app.register_self(%L, %L, %L, %L, %L::jsonb, false, 1, NULL)',
    'bbbbbbbb-0000-4000-8000-0000000000a1', ticket, 'Guest', email,
    (SELECT jsonb_agg(jsonb_build_object('field_id', f.id, 'value',
              CASE WHEN f.core = 'name' THEN to_jsonb('Guest'::text)
                   ELSE to_jsonb(email) END, 'other_text', NULL))
       FROM form_fields f
      WHERE f.event_id = 'bbbbbbbb-0000-4000-8000-0000000000a1'
        AND f.core IN ('name', 'email') AND f.archived_at IS NULL)))
$$;

SELECT pg_temp.expect('before its dates',
  pg_temp.register('cccccccc-0000-4000-8000-0000000000a1', 'a@test.local'),
  'registration: ticket not yet');
SELECT pg_temp.expect('after its dates',
  pg_temp.register('cccccccc-0000-4000-8000-0000000000a2', 'b@test.local'),
  'registration: ticket ended');
SELECT pg_temp.expect('inside its dates',
  pg_temp.register('cccccccc-0000-4000-8000-0000000000a3', 'c@test.local'),
  'ok');

-- Paid checkout asks the same gate.
UPDATE form_fields SET required = true
 WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000a1' AND kind = 'phone';
UPDATE ticket_types SET price_minor = 50000
 WHERE id = 'cccccccc-0000-4000-8000-0000000000a1';
SELECT pg_temp.expect('paid, before its dates',
  pg_temp.try($q$SELECT * FROM app.begin_checkout(
    'bbbbbbbb-0000-4000-8000-0000000000a1', 'cccccccc-0000-4000-8000-0000000000a1',
    'Guest', 'd@test.local', '[]'::jsonb, 1, NULL)$q$),
  'registration: ticket not yet');

SELECT pg_temp.expect('until before from',
  pg_temp.try($q$UPDATE ticket_types
     SET available_from = now(), available_until = now() - interval '1 minute'
   WHERE id = 'cccccccc-0000-4000-8000-0000000000a3'$q$),
  'new row for relation "ticket_types" violates check constraint "ticket_types_available"');
SELECT pg_temp.expect('hidden with no dates',
  pg_temp.try($q$UPDATE ticket_types
     SET available_from = NULL, available_until = NULL, hide_unavailable = true
   WHERE id = 'cccccccc-0000-4000-8000-0000000000a3'$q$),
  'new row for relation "ticket_types" violates check constraint "ticket_types_available"');

ROLLBACK;
