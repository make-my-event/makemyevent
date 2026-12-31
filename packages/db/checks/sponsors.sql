-- Partners and sponsors (20270120090000_event_sponsors): who may write them,
-- who may see them, and what they may hold. Rolled back.
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-000000000701', 'host@sponsors.local', 'Host'),
  ('aaaaaaaa-0000-4000-8000-000000000702', 'helper@sponsors.local', 'Helper'),
  ('aaaaaaaa-0000-4000-8000-000000000703', 'stranger@sponsors.local', 'Stranger');
INSERT INTO events (id, host_user_id, slug, title) VALUES
  ('bbbbbbbb-0000-4000-8000-000000000701', 'aaaaaaaa-0000-4000-8000-000000000701', 'sponsors-check', 'Sponsors'),
  ('bbbbbbbb-0000-4000-8000-000000000702', 'aaaaaaaa-0000-4000-8000-000000000703', 'sponsors-other', 'Other');
INSERT INTO event_members (event_id, user_id, role, display_name, email, joined_at) VALUES
  ('bbbbbbbb-0000-4000-8000-000000000701', 'aaaaaaaa-0000-4000-8000-000000000702', 'volunteer', 'Helper', 'helper@sponsors.local', now());
-- The stranger's own event has a tier the host must not borrow.
INSERT INTO event_sponsor_tiers (id, event_id, name) VALUES
  ('cccccccc-0000-4000-8000-000000000709', 'bbbbbbbb-0000-4000-8000-000000000702', 'Theirs');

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

CREATE FUNCTION pg_temp.sponsor(tier text, name text, logo text, url text) RETURNS text
  LANGUAGE sql AS $$
    SELECT pg_temp.try(format(
      'INSERT INTO event_sponsors (event_id, tier_id, name, logo_path, url)
         VALUES (%L, %L, %L, %L, %L)',
      'bbbbbbbb-0000-4000-8000-000000000701', tier, name, logo, url))
  $$;
CREATE FUNCTION pg_temp.seen() RETURNS text
  LANGUAGE sql AS $$
    SELECT (SELECT count(*) FROM event_sponsor_tiers
             WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000701')::text
      || '/' ||
           (SELECT count(*) FROM event_sponsors
             WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000701')::text
  $$;

SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-000000000701', true),
       set_config('app.aal', 'aal2', true);
SET LOCAL ROLE app_user;

SELECT pg_temp.expect('the host adds a tier', pg_temp.try(
  $q$INSERT INTO event_sponsor_tiers (id, event_id, name, size) VALUES
     ('cccccccc-0000-4000-8000-000000000701',
      'bbbbbbbb-0000-4000-8000-000000000701', 'Gold', 'large')$q$), 'ok');
SELECT pg_temp.expect('a name and nothing else',
  pg_temp.sponsor('cccccccc-0000-4000-8000-000000000701', 'Acme', NULL, NULL), 'ok');
SELECT pg_temp.expect('with a logo and link', pg_temp.sponsor(
  'cccccccc-0000-4000-8000-000000000701', 'Globex',
  'events/bbbbbbbb-0000-4000-8000-000000000701/sponsor-0b1e2f3a-1111-4222-8333-444455556666.webp',
  'https://globex.example'), 'ok');

SELECT pg_temp.expect('a logo from another folder is refused', pg_temp.sponsor(
  'cccccccc-0000-4000-8000-000000000701', 'Bad',
  'events/bbbbbbbb-0000-4000-8000-000000000702/sponsor-0b1e2f3a-1111-4222-8333-444455556666.webp',
  NULL), '23514');
SELECT pg_temp.expect('the event poster as a logo is refused', pg_temp.sponsor(
  'cccccccc-0000-4000-8000-000000000701', 'Bad',
  'events/bbbbbbbb-0000-4000-8000-000000000701/poster-0b1e2f3a-1111-4222-8333-444455556666',
  NULL), '23514');
SELECT pg_temp.expect('http is refused', pg_temp.sponsor(
  'cccccccc-0000-4000-8000-000000000701', 'Bad', NULL, 'http://bad.example'), '23514');
SELECT pg_temp.expect('javascript: is refused', pg_temp.sponsor(
  'cccccccc-0000-4000-8000-000000000701', 'Bad', NULL, 'javascript:alert(1)'), '23514');
SELECT pg_temp.expect('an empty name is refused', pg_temp.sponsor(
  'cccccccc-0000-4000-8000-000000000701', ' ', NULL, NULL), '23514');
SELECT pg_temp.expect('another event''s tier is refused', pg_temp.sponsor(
  'cccccccc-0000-4000-8000-000000000709', 'Bad', NULL, NULL), '23503');
SELECT pg_temp.expect('an unknown size is refused', pg_temp.try(
  $q$UPDATE event_sponsor_tiers SET size = 'huge'
      WHERE id = 'cccccccc-0000-4000-8000-000000000701'$q$), '23514');

SELECT pg_temp.expect('the host sees both', pg_temp.seen(), '1/2');

-- A volunteer sees the draft's sponsors but cannot change them.
SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-000000000702', true);
SELECT pg_temp.expect('a volunteer cannot add', pg_temp.sponsor(
  'cccccccc-0000-4000-8000-000000000701', 'Nope', NULL, NULL), '42501');
UPDATE event_sponsors SET name = 'Changed'
  WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000701';
DELETE FROM event_sponsor_tiers WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000701';

-- A stranger and a visitor see nothing of a draft.
SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-000000000703', true);
SELECT pg_temp.expect('a stranger sees nothing of a draft', pg_temp.seen(), '0/0');
SELECT pg_temp.expect('a stranger cannot add', pg_temp.sponsor(
  'cccccccc-0000-4000-8000-000000000701', 'Nope', NULL, NULL), '42501');
SELECT set_config('app.user_id', '', true);
SELECT pg_temp.expect('a visitor sees nothing of a draft', pg_temp.seen(), '0/0');

-- Published: everyone sees them.
RESET ROLE;
UPDATE events SET status = 'published', published_at = now(),
  currency = 'INR', time_zone = 'Asia/Kolkata', starts_at = now() + interval '1 day',
  ends_at = now() + interval '2 days', venue_name = 'Hall'
  WHERE id = 'bbbbbbbb-0000-4000-8000-000000000701';
SET LOCAL ROLE app_user;
SELECT pg_temp.expect('a visitor sees a published event''s sponsors', pg_temp.seen(), '1/2');
SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-000000000701', true);
SELECT pg_temp.expect('the volunteer changed nothing', (SELECT count(*)::text
  FROM event_sponsors WHERE name = 'Changed'), '0');

-- Deleting the tier takes its sponsors.
DELETE FROM event_sponsor_tiers WHERE id = 'cccccccc-0000-4000-8000-000000000701';
SELECT pg_temp.expect('a tier takes its sponsors', pg_temp.seen(), '0/0');

ROLLBACK;
