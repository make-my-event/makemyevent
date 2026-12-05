-- The event status rules (20261204090000_event_status): which moves between
-- draft, published, completed and cancelled are allowed, as the host makes
-- them under the policies; that a completed event takes no one new; and that
-- each move is in the audit log. Rolled back.
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-000000000031', 'status-host@test.local', 'Host');
-- Two events: one that stays empty, one that gets a guest.
INSERT INTO events (id, host_user_id, slug, title, time_zone, starts_at, ends_at, venue_name)
VALUES
  ('bbbbbbbb-0000-4000-8000-000000000031', 'aaaaaaaa-0000-4000-8000-000000000031',
   'status-empty', 'Empty', 'Asia/Kolkata', now() + interval '2 days',
   now() + interval '3 days', 'Hall'),
  ('bbbbbbbb-0000-4000-8000-000000000032', 'aaaaaaaa-0000-4000-8000-000000000031',
   'status-guests', 'Guests', 'Asia/Kolkata', now() + interval '2 days',
   now() + interval '3 days', 'Hall');
INSERT INTO ticket_types (id, event_id, name) VALUES
  ('cccccccc-0000-4000-8000-000000000031', 'bbbbbbbb-0000-4000-8000-000000000031', 'Free'),
  ('cccccccc-0000-4000-8000-000000000032', 'bbbbbbbb-0000-4000-8000-000000000032', 'Free');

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

-- Moves one event to a status.
CREATE FUNCTION pg_temp.move(event text, status text) RETURNS text
  LANGUAGE sql AS $$
  SELECT pg_temp.try(format(
    'UPDATE events SET status = %L, currency = coalesce(currency, ''INR'') WHERE id = %L',
    status, event))
$$;

GRANT EXECUTE ON FUNCTION pg_temp.try(text), pg_temp.expect(text, text, text),
  pg_temp.move(text, text) TO app_user;

SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-000000000031', true),
       set_config('app.aal', 'aal2', true);
SET LOCAL ROLE app_user;

-- A draft can't be cancelled or completed; it is published, or deleted.
SELECT pg_temp.expect('draft to cancelled',
  pg_temp.move('bbbbbbbb-0000-4000-8000-000000000031', 'cancelled'), 'status: not allowed');
SELECT pg_temp.expect('draft to completed',
  pg_temp.move('bbbbbbbb-0000-4000-8000-000000000031', 'completed'), 'status: not allowed');
SELECT pg_temp.expect('draft to published',
  pg_temp.move('bbbbbbbb-0000-4000-8000-000000000031', 'published'), 'ok');

-- Back to a draft while nobody has registered.
SELECT pg_temp.expect('empty back to draft',
  pg_temp.move('bbbbbbbb-0000-4000-8000-000000000031', 'draft'), 'ok');
SELECT pg_temp.expect('published again',
  pg_temp.move('bbbbbbbb-0000-4000-8000-000000000031', 'published'), 'ok');

-- Completed and back, while the end is ahead; published_at stays put.
SELECT pg_temp.expect('published to completed',
  pg_temp.move('bbbbbbbb-0000-4000-8000-000000000031', 'completed'), 'ok');
SELECT pg_temp.expect('completed to draft',
  pg_temp.move('bbbbbbbb-0000-4000-8000-000000000031', 'draft'), 'status: not allowed');
SELECT pg_temp.expect('completed to published',
  pg_temp.move('bbbbbbbb-0000-4000-8000-000000000031', 'published'), 'ok');

-- With a guest, it can't go back to a draft.
SELECT pg_temp.expect('guests event published',
  pg_temp.move('bbbbbbbb-0000-4000-8000-000000000032', 'published'), 'ok');
INSERT INTO registrations (event_id, ticket_type_id, attendee_name, attendee_email, source)
VALUES ('bbbbbbbb-0000-4000-8000-000000000032', 'cccccccc-0000-4000-8000-000000000032',
  'G', 'g@test.local', 'invite');
SELECT pg_temp.expect('guests back to draft',
  pg_temp.move('bbbbbbbb-0000-4000-8000-000000000032', 'draft'), 'status: has guests');

-- Completed takes no one new (the gate is internal: asked as its owner).
SELECT pg_temp.expect('guests completed',
  pg_temp.move('bbbbbbbb-0000-4000-8000-000000000032', 'completed'), 'ok');
RESET ROLE;
SELECT pg_temp.expect('register on completed', pg_temp.try($q$
  SELECT app.registration_gate(e, t) FROM events e, ticket_types t
   WHERE e.id = 'bbbbbbbb-0000-4000-8000-000000000032'
     AND t.id = 'cccccccc-0000-4000-8000-000000000032'$q$), 'registration: closed');
SET LOCAL ROLE app_user;

-- Cancelled is final.
SELECT pg_temp.expect('completed to cancelled',
  pg_temp.move('bbbbbbbb-0000-4000-8000-000000000032', 'cancelled'), 'ok');
SELECT pg_temp.expect('cancelled to published',
  pg_temp.move('bbbbbbbb-0000-4000-8000-000000000032', 'published'), 'status: cancelled is final');

RESET ROLE;

-- Every move is in the audit log.
SELECT pg_temp.expect('audit lines',
  (SELECT count(*)::text FROM audit_log
    WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000032' AND action = 'event.status'),
  '3');

-- Reopening is refused once the end has passed.
UPDATE events SET status = 'completed', ends_at = now() - interval '1 hour',
  starts_at = now() - interval '2 hours'
 WHERE id = 'bbbbbbbb-0000-4000-8000-000000000031';
SELECT pg_temp.expect('reopen after the end',
  pg_temp.move('bbbbbbbb-0000-4000-8000-000000000031', 'published'), 'status: already over');

ROLLBACK;
