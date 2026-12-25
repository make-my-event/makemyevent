-- The rules every certificate is held to, whoever writes it. Rolled back.
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-000000000201', 'host@certs.local', 'Host'),
  ('aaaaaaaa-0000-4000-8000-000000000202', 'helper@certs.local', 'Helper'),
  ('aaaaaaaa-0000-4000-8000-000000000203', 'stranger@certs.local', 'Stranger');
INSERT INTO events (id, host_user_id, slug, title) VALUES
  ('bbbbbbbb-0000-4000-8000-000000000201', 'aaaaaaaa-0000-4000-8000-000000000201', 'certs-check', 'Certs'),
  ('bbbbbbbb-0000-4000-8000-000000000202', 'aaaaaaaa-0000-4000-8000-000000000203', 'certs-other', 'Other');
INSERT INTO event_members (event_id, user_id, role, display_name, email, joined_at) VALUES
  ('bbbbbbbb-0000-4000-8000-000000000201', 'aaaaaaaa-0000-4000-8000-000000000202', 'volunteer', 'Helper', 'helper@certs.local', now());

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

-- A new certificate for `event`, with an A4 landscape design (1600 × 1131
-- on the sheet) unless `path` is null.
CREATE FUNCTION pg_temp.add(event text, name text, layers text DEFAULT '[]',
    path text DEFAULT 'own', width int DEFAULT 3508, height int DEFAULT 2480,
    rules text DEFAULT '[]', match text DEFAULT 'all') RETURNS text
  LANGUAGE sql AS $$
    SELECT pg_temp.try(format(
      'INSERT INTO certificates (event_id, name, image_path, image_width, image_height, layers, rules, match)
       VALUES (%L, %L, %L, %s, %s, %L, %L, %L)',
      event, name,
      CASE WHEN path = 'own' THEN 'events/' || event || '/cert-11111111-1111-4111-8111-111111111111.webp' ELSE path END,
      CASE WHEN path IS NULL THEN 'NULL' ELSE width::text END,
      CASE WHEN path IS NULL THEN 'NULL' ELSE height::text END,
      layers, rules, match))
  $$;

CREATE TEMP TABLE good (layers text);
INSERT INTO good VALUES ('[
  {"id":"name","kind":"text","source":{"type":"field","field":"guest_name"},"x":380,"y":450,"width":840,"size":84,"font":"playfair-display","bold":false,"align":"center","lines":2,"colour":"#1d2b4a"},
  {"id":"sig","kind":"picture","path":"events/bbbbbbbb-0000-4000-8000-000000000201/cert-22222222-2222-4222-8222-222222222222.webp","x":280,"y":795,"width":260,"height":87},
  {"id":"qr","kind":"qr","x":84,"y":880,"size":120}]');
GRANT SELECT ON good TO app_user;

SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-000000000201', true),
       set_config('app.aal', 'aal2', true);
SET LOCAL ROLE app_user;

SELECT pg_temp.expect('a certificate', pg_temp.add('bbbbbbbb-0000-4000-8000-000000000201', 'Participation', (SELECT layers FROM good),
  rules => '[{"type":"check_in","mode":"any_day"}]'), 'ok');
SELECT pg_temp.expect('one waiting for its design', pg_temp.add('bbbbbbbb-0000-4000-8000-000000000201', 'Podium', path => NULL), 'ok');
SELECT pg_temp.expect('stamped by the database', (SELECT string_agg(coalesce(created_by_id::text, '-'), ',') FROM certificates WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000201'), 'aaaaaaaa-0000-4000-8000-000000000201,aaaaaaaa-0000-4000-8000-000000000201');
SELECT pg_temp.expect('same name, other case', pg_temp.add('bbbbbbbb-0000-4000-8000-000000000201', 'participation'), '23505');
SELECT pg_temp.expect('blank name', pg_temp.add('bbbbbbbb-0000-4000-8000-000000000201', '  '), '23514');
SELECT pg_temp.expect('long name', pg_temp.add('bbbbbbbb-0000-4000-8000-000000000201', repeat('x', 61)), '23514');
SELECT pg_temp.expect('a design from elsewhere', pg_temp.add('bbbbbbbb-0000-4000-8000-000000000201', 'A', path => 'https://example.com/x.png'), '23514');
SELECT pg_temp.expect('another event''s design', pg_temp.add('bbbbbbbb-0000-4000-8000-000000000201', 'B', path => 'events/bbbbbbbb-0000-4000-8000-000000000202/cert-11111111-1111-4111-8111-111111111111.webp'), '23514');
SELECT pg_temp.expect('a design with no size', pg_temp.try($q$INSERT INTO certificates (event_id, name, image_path) VALUES ('bbbbbbbb-0000-4000-8000-000000000201', 'C', 'events/bbbbbbbb-0000-4000-8000-000000000201/cert-11111111-1111-4111-8111-111111111111.webp')$q$), '23514');
SELECT pg_temp.expect('a sliver of a design', pg_temp.add('bbbbbbbb-0000-4000-8000-000000000201', 'D', width => 400, height => 2000), '23514');
SELECT pg_temp.expect('layers with no design', pg_temp.add('bbbbbbbb-0000-4000-8000-000000000201', 'E', (SELECT layers FROM good), path => NULL), '23514');
SELECT pg_temp.expect('another event''s picture', pg_temp.add('bbbbbbbb-0000-4000-8000-000000000201', 'F',
  replace((SELECT layers FROM good), 'bbbbbbbb-0000-4000-8000-000000000201/cert-2222', 'bbbbbbbb-0000-4000-8000-000000000202/cert-2222')), '23514');
SELECT pg_temp.expect('a named colour', pg_temp.add('bbbbbbbb-0000-4000-8000-000000000201', 'G',
  replace((SELECT layers FROM good), '#1d2b4a', 'red')), '23514');
SELECT pg_temp.expect('off the bottom', pg_temp.add('bbbbbbbb-0000-4000-8000-000000000201', 'H',
  replace((SELECT layers FROM good), '"y":450', '"y":1000')), '23514');
SELECT pg_temp.expect('four lines', pg_temp.add('bbbbbbbb-0000-4000-8000-000000000201', 'I',
  replace((SELECT layers FROM good), '"lines":2', '"lines":4')), '23514');
SELECT pg_temp.expect('two codes', pg_temp.add('bbbbbbbb-0000-4000-8000-000000000201', 'J',
  '[{"id":"qr","kind":"qr","x":84,"y":100,"size":120},{"id":"qr","kind":"qr","x":400,"y":100,"size":120}]'), '23514');
SELECT pg_temp.expect('a position as text', pg_temp.add('bbbbbbbb-0000-4000-8000-000000000201', 'K',
  '[{"id":"qr","kind":"qr","x":"84","y":100,"size":120}]'), '23514');
SELECT pg_temp.expect('a rule of no known type', pg_temp.add('bbbbbbbb-0000-4000-8000-000000000201', 'L', rules => '[{"type":"magic"}]'), '23514');
SELECT pg_temp.expect('a match of no known kind', pg_temp.add('bbbbbbbb-0000-4000-8000-000000000201', 'M', match => 'most'), '23514');
SELECT pg_temp.expect('another event', pg_temp.add('bbbbbbbb-0000-4000-8000-000000000202', 'Theirs'), '42501');
SELECT pg_temp.expect('who made it, not sent', pg_temp.try($q$UPDATE certificates SET created_by_id = NULL WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000201'$q$), '42501');
SELECT pg_temp.expect('moved to another event', pg_temp.try($q$UPDATE certificates SET event_id = 'bbbbbbbb-0000-4000-8000-000000000202' WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000201'$q$), '42501');
SELECT pg_temp.expect('renamed', pg_temp.try($q$UPDATE certificates SET name = 'Podium winners' WHERE name = 'Podium'$q$), 'ok');

-- At the first step only, the host's event is closed.
SELECT set_config('app.aal', 'aal1', true);
SELECT pg_temp.expect('needs the second step', pg_temp.add('bbbbbbbb-0000-4000-8000-000000000201', 'Volunteer'), '42501');

-- A volunteer neither reads nor changes them.
SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-000000000202', true),
       set_config('app.aal', 'aal2', true);
SELECT pg_temp.expect('volunteer reads', (SELECT count(*)::text FROM certificates WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000201'), '0');
SELECT pg_temp.expect('volunteer adds', pg_temp.add('bbbbbbbb-0000-4000-8000-000000000201', 'Volunteer'), '42501');

-- Someone off the team sees nothing.
SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-000000000203', true);
SELECT pg_temp.expect('stranger reads', (SELECT count(*)::text FROM certificates WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000201'), '0');

-- The host deletes one.
SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-000000000201', true);
SELECT pg_temp.expect('deleted', pg_temp.try($q$DELETE FROM certificates WHERE name = 'Podium winners'$q$), 'ok');
SELECT pg_temp.expect('one left', (SELECT count(*)::text FROM certificates WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000201'), '1');

-- Deleting the event takes its certificates.
RESET ROLE;
DELETE FROM events WHERE id = 'bbbbbbbb-0000-4000-8000-000000000201';
SELECT pg_temp.expect('gone with the event', (SELECT count(*)::text FROM certificates WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000201'), '0');

ROLLBACK;
