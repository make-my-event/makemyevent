-- Event page colour (20270110090000_event_theme): who may set it and what
-- it may hold. Rolled back.
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-000000000601', 'host@theme.local', 'Host'),
  ('aaaaaaaa-0000-4000-8000-000000000602', 'helper@theme.local', 'Helper'),
  ('aaaaaaaa-0000-4000-8000-000000000603', 'stranger@theme.local', 'Stranger');
INSERT INTO events (id, host_user_id, slug, title) VALUES
  ('bbbbbbbb-0000-4000-8000-000000000601', 'aaaaaaaa-0000-4000-8000-000000000601', 'theme-check', 'Theme');
INSERT INTO event_members (event_id, user_id, role, display_name, email, joined_at) VALUES
  ('bbbbbbbb-0000-4000-8000-000000000601', 'aaaaaaaa-0000-4000-8000-000000000602', 'volunteer', 'Helper', 'helper@theme.local', now());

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

CREATE FUNCTION pg_temp.theme(fill text, c1 text, c2 text, angle int) RETURNS text
  LANGUAGE sql AS $$
    SELECT pg_temp.try(format(
      'UPDATE events SET theme_fill = %L, theme_color = %L, theme_color_2 = %L,
         theme_angle = %L WHERE id = %L', fill, c1, c2, angle,
      'bbbbbbbb-0000-4000-8000-000000000601'))
  $$;
CREATE FUNCTION pg_temp.saved() RETURNS text
  LANGUAGE sql AS $$
    SELECT concat_ws(' ', theme_fill, theme_color, theme_color_2, theme_angle)
      FROM events WHERE id = 'bbbbbbbb-0000-4000-8000-000000000601'
  $$;

SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-000000000601', true),
       set_config('app.aal', 'aal2', true);
SET LOCAL ROLE app_user;

SELECT pg_temp.expect('a solid colour',
  pg_temp.theme('solid', '#7048e8', NULL, NULL), 'ok');
SELECT pg_temp.expect('a linear gradient',
  pg_temp.theme('linear', '#f76707', '#c2255c', 135), 'ok');
SELECT pg_temp.expect('it is kept', pg_temp.saved(), 'linear #f76707 #c2255c 135');
SELECT pg_temp.expect('a radial gradient',
  pg_temp.theme('radial', '#1098ad', '#4c6ef5', NULL), 'ok');
SELECT pg_temp.expect('back to the default',
  pg_temp.theme(NULL, NULL, NULL, NULL), 'ok');

SELECT pg_temp.expect('upper case is refused (the app stores lower case)',
  pg_temp.theme('solid', '#7048E8', NULL, NULL), '23514');
SELECT pg_temp.expect('a name is refused',
  pg_temp.theme('solid', 'red', NULL, NULL), '23514');
SELECT pg_temp.expect('CSS is refused',
  pg_temp.theme('solid', '#000;}body{', NULL, NULL), '23514');
SELECT pg_temp.expect('a short code is refused',
  pg_temp.theme('solid', '#fff', NULL, NULL), '23514');
SELECT pg_temp.expect('a gradient needs its second colour',
  pg_temp.theme('linear', '#f76707', NULL, 90), '23514');
SELECT pg_temp.expect('a linear gradient needs its angle',
  pg_temp.theme('linear', '#f76707', '#c2255c', NULL), '23514');
SELECT pg_temp.expect('a solid colour has no second colour',
  pg_temp.theme('solid', '#f76707', '#c2255c', NULL), '23514');
SELECT pg_temp.expect('a radial gradient has no angle',
  pg_temp.theme('radial', '#f76707', '#c2255c', 45), '23514');
SELECT pg_temp.expect('an angle past 359 is refused',
  pg_temp.theme('linear', '#f76707', '#c2255c', 360), '23514');
SELECT pg_temp.expect('an unknown fill is refused',
  pg_temp.theme('conic', '#f76707', '#c2255c', NULL), '23514');
SELECT pg_temp.expect('a colour with no fill is refused',
  pg_temp.theme(NULL, '#f76707', NULL, NULL), '23514');

SELECT pg_temp.expect('set again', pg_temp.theme('solid', '#7048e8', NULL, NULL), 'ok');

SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-000000000602', true);
SELECT pg_temp.theme('solid', '#e03131', NULL, NULL);
SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-000000000603', true);
SELECT pg_temp.theme('solid', '#e03131', NULL, NULL);
SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-000000000601', true);
SELECT pg_temp.expect('a volunteer and a stranger change nothing',
  pg_temp.saved(), 'solid #7048e8');

ROLLBACK;
