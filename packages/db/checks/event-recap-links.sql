-- Recap links: who may set them and what they may hold. Rolled back.
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-000000000501', 'host@recap.local', 'Host'),
  ('aaaaaaaa-0000-4000-8000-000000000502', 'helper@recap.local', 'Helper'),
  ('aaaaaaaa-0000-4000-8000-000000000503', 'stranger@recap.local', 'Stranger');
INSERT INTO events (id, host_user_id, slug, title) VALUES
  ('bbbbbbbb-0000-4000-8000-000000000501', 'aaaaaaaa-0000-4000-8000-000000000501', 'recap-check', 'Recap');
INSERT INTO event_members (event_id, user_id, role, display_name, email, joined_at) VALUES
  ('bbbbbbbb-0000-4000-8000-000000000501', 'aaaaaaaa-0000-4000-8000-000000000502', 'volunteer', 'Helper', 'helper@recap.local', now());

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

CREATE FUNCTION pg_temp.set(col text, val text) RETURNS text
  LANGUAGE sql AS $$
    SELECT pg_temp.try(format(
      'UPDATE events SET %I = %L WHERE id = %L', col, val,
      'bbbbbbbb-0000-4000-8000-000000000501'))
  $$;

SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-000000000501', true),
       set_config('app.aal', 'aal2', true);
SET LOCAL ROLE app_user;

SELECT pg_temp.expect('the organizer adds a video link',
  pg_temp.set('recap_video_url', 'https://www.youtube.com/watch?v=abc'), 'ok');
SELECT pg_temp.expect('and an album link',
  pg_temp.set('recap_album_url', 'https://photos.app.goo.gl/xyz'), 'ok');
SELECT pg_temp.expect('it is kept',
  (SELECT recap_album_url FROM events WHERE id = 'bbbbbbbb-0000-4000-8000-000000000501'),
  'https://photos.app.goo.gl/xyz');
SELECT pg_temp.expect('http is refused',
  pg_temp.set('recap_video_url', 'http://example.com/v'), '23514');
SELECT pg_temp.expect('javascript is refused',
  pg_temp.set('recap_album_url', 'javascript:alert(1)'), '23514');
SELECT pg_temp.expect('a space is refused',
  pg_temp.set('recap_album_url', 'https://example.com/a b'), '23514');
SELECT pg_temp.expect('over 500 characters is refused',
  pg_temp.set('recap_video_url', 'https://example.com/' || repeat('a', 490)), '23514');
SELECT pg_temp.expect('taking one off',
  pg_temp.try($q$UPDATE events SET recap_video_url = NULL
    WHERE id = 'bbbbbbbb-0000-4000-8000-000000000501'$q$), 'ok');

SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-000000000502', true);
SELECT pg_temp.expect('a volunteer changes nothing',
  (SELECT count(*)::text FROM (
     SELECT 1 FROM (SELECT pg_temp.set('recap_album_url', 'https://evil.example.com')) x) y)
  || (SELECT recap_album_url FROM events WHERE id = 'bbbbbbbb-0000-4000-8000-000000000501'),
  '1https://photos.app.goo.gl/xyz');

SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-000000000503', true);
SELECT pg_temp.set('recap_album_url', 'https://evil.example.com');
SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-000000000501', true);
SELECT pg_temp.expect('nor does someone else',
  (SELECT recap_album_url FROM events WHERE id = 'bbbbbbbb-0000-4000-8000-000000000501'),
  'https://photos.app.goo.gl/xyz');

ROLLBACK;
