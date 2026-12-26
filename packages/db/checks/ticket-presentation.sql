-- How a ticket is presented (20270101090000_ticket_presentation): a label
-- with an optional dot, a category, a regular price only above a paid
-- price; a release waits for another ticket of the same event, never in a
-- ring; an answer rule asks one choice question of the event, asked of
-- everyone, by its own options, and every rule on the event asks the same
-- one; that question can't then leave the form, change kind, gain a "Show
-- if" or lose an option in use; a copied event points at its own tickets
-- and questions. Rolled back.
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-0000000000f1', 'present-host@test.local', 'Host');
INSERT INTO events (id, host_user_id, slug, title, currency, time_zone, venue_name) VALUES
  ('bbbbbbbb-0000-4000-8000-0000000000f1', 'aaaaaaaa-0000-4000-8000-0000000000f1',
   'present-one', 'One', 'INR', 'Asia/Kolkata', 'Hall'),
  ('bbbbbbbb-0000-4000-8000-0000000000f2', 'aaaaaaaa-0000-4000-8000-0000000000f1',
   'present-two', 'Two', 'INR', 'Asia/Kolkata', 'Hall');
-- Paid tickets need a phone question everyone is asked.
INSERT INTO form_fields (event_id, kind, label, position, required) VALUES
  ('bbbbbbbb-0000-4000-8000-0000000000f1', 'phone', 'Phone', 9, true);
INSERT INTO ticket_types (id, event_id, name, price_minor, position) VALUES
  ('cccccccc-0000-4000-8000-0000000000f1', 'bbbbbbbb-0000-4000-8000-0000000000f1', 'Early', 40000, 0),
  ('cccccccc-0000-4000-8000-0000000000f2', 'bbbbbbbb-0000-4000-8000-0000000000f1', 'Regular', 50000, 1),
  ('cccccccc-0000-4000-8000-0000000000f3', 'bbbbbbbb-0000-4000-8000-0000000000f1', 'Late', 0, 2),
  ('cccccccc-0000-4000-8000-0000000000f4', 'bbbbbbbb-0000-4000-8000-0000000000f2', 'Elsewhere', 0, 0);
INSERT INTO form_fields (id, event_id, kind, label, position, settings, show_if) VALUES
  ('eeeeeeee-0000-4000-8000-0000000000f1', 'bbbbbbbb-0000-4000-8000-0000000000f1',
   'radio', 'Profession', 10,
   '{"options":[{"id":"student","label":"Student"},{"id":"pro","label":"Professional"}]}', NULL),
  ('eeeeeeee-0000-4000-8000-0000000000f2', 'bbbbbbbb-0000-4000-8000-0000000000f1',
   'yes_no', 'Member?', 11, '{}', NULL),
  ('eeeeeeee-0000-4000-8000-0000000000f3', 'bbbbbbbb-0000-4000-8000-0000000000f1',
   'short_text', 'College', 12, '{}', NULL),
  ('eeeeeeee-0000-4000-8000-0000000000f4', 'bbbbbbbb-0000-4000-8000-0000000000f1',
   'select', 'Track', 13, '{"options":[{"id":"web","label":"Web"}]}',
   '{"match":"all","conditions":[{"source":"ticket","op":"any_of","value":["cccccccc-0000-4000-8000-0000000000f1"]}]}'),
  ('eeeeeeee-0000-4000-8000-0000000000f5', 'bbbbbbbb-0000-4000-8000-0000000000f2',
   'radio', 'Other event', 10, '{"options":[{"id":"a","label":"A"}]}', NULL);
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
  IF got IS DISTINCT FROM wanted AND strpos(got, wanted) = 0 THEN
    RAISE EXCEPTION '%: got %, wanted %', what, got, wanted;
  END IF;
END
$$;

-- Set on one ticket; each try is its own statement, so a refusal changes nothing.
CREATE FUNCTION pg_temp.set(ticket text, assignments text) RETURNS text
  LANGUAGE sql AS $$
  SELECT pg_temp.try(format('UPDATE ticket_types SET %s WHERE id = %L',
    assignments, 'cccccccc-0000-4000-8000-0000000000' || ticket))
$$;

-- Label, category and the regular price.
SELECT pg_temp.expect('label', pg_temp.set('f1', $$label = 'Early Bird', label_tone = 2$$), 'ok');
SELECT pg_temp.expect('long label', pg_temp.set('f1', $$label = repeat('x', 25)$$), 'ticket_types_label');
SELECT pg_temp.expect('padded label', pg_temp.set('f1', $$label = ' Early'$$), 'ticket_types_label');
SELECT pg_temp.expect('dot, no label', pg_temp.set('f2', $$label_tone = 1$$), 'ticket_types_label');
SELECT pg_temp.expect('sixth colour', pg_temp.set('f1', $$label_tone = 6$$), 'ticket_types_label');
SELECT pg_temp.expect('category', pg_temp.set('f1', $$category = 'Passes'$$), 'ok');
SELECT pg_temp.expect('long category', pg_temp.set('f1', $$category = repeat('x', 41)$$), 'ticket_types_category');
SELECT pg_temp.expect('regular price', pg_temp.set('f1', $$regular_price_minor = 50000$$), 'ok');
SELECT pg_temp.expect('regular = price', pg_temp.set('f2', $$regular_price_minor = 50000$$), 'ticket_types_regular_price');
SELECT pg_temp.expect('free crossed', pg_temp.set('f3', $$regular_price_minor = 10000$$), 'ticket_types_regular_price');
SELECT pg_temp.expect('price above regular', pg_temp.set('f1', $$price_minor = 60000$$), 'ticket_types_regular_price');

-- Releases.
SELECT pg_temp.expect('release', pg_temp.set('f2', $$show_after_ticket_id = 'cccccccc-0000-4000-8000-0000000000f1'$$), 'ok');
SELECT pg_temp.expect('chain', pg_temp.set('f3', $$show_after_ticket_id = 'cccccccc-0000-4000-8000-0000000000f2'$$), 'ok');
SELECT pg_temp.expect('itself', pg_temp.set('f1', $$show_after_ticket_id = id$$), 'ticket: release loop');
SELECT pg_temp.expect('ring', pg_temp.set('f1', $$show_after_ticket_id = 'cccccccc-0000-4000-8000-0000000000f3'$$), 'ticket: release loop');
SELECT pg_temp.expect('other event', pg_temp.set('f1', $$show_after_ticket_id = 'cccccccc-0000-4000-8000-0000000000f4'$$), 'ticket: release not this event');

-- Answer rules.
SELECT pg_temp.expect('answer rule', pg_temp.set('f1',
  $$show_if_field_id = 'eeeeeeee-0000-4000-8000-0000000000f1', show_if_op = 'any_of', show_if_values = ARRAY['student']$$), 'ok');
SELECT pg_temp.expect('half a rule', pg_temp.set('f2',
  $$show_if_field_id = 'eeeeeeee-0000-4000-8000-0000000000f1'$$), 'ticket_types_show_if');
SELECT pg_temp.expect('no values', pg_temp.set('f2',
  $$show_if_field_id = 'eeeeeeee-0000-4000-8000-0000000000f1', show_if_op = 'any_of', show_if_values = ARRAY[]::text[]$$), 'ticket_types_show_if');
SELECT pg_temp.expect('not an option', pg_temp.set('f2',
  $$show_if_field_id = 'eeeeeeee-0000-4000-8000-0000000000f1', show_if_op = 'none_of', show_if_values = ARRAY['teacher']$$), 'ticket: answer not an option');
SELECT pg_temp.expect('same question', pg_temp.set('f2',
  $$show_if_field_id = 'eeeeeeee-0000-4000-8000-0000000000f1', show_if_op = 'none_of', show_if_values = ARRAY['student']$$), 'ok');
SELECT pg_temp.expect('second question', pg_temp.set('f3',
  $$show_if_field_id = 'eeeeeeee-0000-4000-8000-0000000000f2', show_if_op = 'any_of', show_if_values = ARRAY['yes']$$), 'ticket: one question per event');
SELECT pg_temp.expect('text question', pg_temp.set('f3',
  $$show_if_field_id = 'eeeeeeee-0000-4000-8000-0000000000f3', show_if_op = 'any_of', show_if_values = ARRAY['x']$$), 'ticket: question not a choice');
SELECT pg_temp.expect('branched question', pg_temp.set('f3',
  $$show_if_field_id = 'eeeeeeee-0000-4000-8000-0000000000f4', show_if_op = 'any_of', show_if_values = ARRAY['web']$$), 'ticket: question has show if');
SELECT pg_temp.expect('other event question', pg_temp.set('f3',
  $$show_if_field_id = 'eeeeeeee-0000-4000-8000-0000000000f5', show_if_op = 'any_of', show_if_values = ARRAY['a']$$), 'ticket: question not this event');

-- The question in use stays as the tickets need it.
CREATE FUNCTION pg_temp.field(assignments text) RETURNS text
  LANGUAGE sql AS $$
  SELECT pg_temp.try(format('UPDATE form_fields SET %s WHERE id = %L',
    assignments, 'eeeeeeee-0000-4000-8000-0000000000f1'))
$$;
SELECT pg_temp.expect('relabel', pg_temp.field($$label = 'Your work'$$), 'ok');
SELECT pg_temp.expect('new option', pg_temp.field(
  $$settings = '{"options":[{"id":"student","label":"Student"},{"id":"pro","label":"Professional"},{"id":"x","label":"X"}]}'$$), 'ok');
SELECT pg_temp.expect('drop unused option', pg_temp.field(
  $$settings = '{"options":[{"id":"student","label":"Student"}]}'$$), 'ok');
SELECT pg_temp.expect('drop used option', pg_temp.field(
  $$settings = '{"options":[{"id":"pro","label":"Professional"}]}'$$), 'form: question used by a ticket');
SELECT pg_temp.expect('archive', pg_temp.field($$archived_at = now(), position = NULL$$), 'form: question used by a ticket');
SELECT pg_temp.expect('kind', pg_temp.field($$kind = 'select'$$), 'form: question used by a ticket');
SELECT pg_temp.expect('show if', pg_temp.field(
  $$show_if = '{"match":"all","conditions":[{"source":"ticket","op":"any_of","value":[]}]}'$$), 'form: question used by a ticket');
SELECT pg_temp.expect('delete', pg_temp.try(
  $$DELETE FROM form_fields WHERE id = 'eeeeeeee-0000-4000-8000-0000000000f1'$$), 'foreign key');

-- Deleting the ticket a release waits for lets it show.
UPDATE ticket_types SET show_after_ticket_id = NULL WHERE id = 'cccccccc-0000-4000-8000-0000000000f3';
DELETE FROM ticket_types WHERE id = 'cccccccc-0000-4000-8000-0000000000f3';

-- A copy keeps it all, on its own rows.
-- Checked at commit, as in the app: the copy's form comes after its tickets.
SET CONSTRAINTS ALL DEFERRED;
GRANT EXECUTE ON FUNCTION pg_temp.try(text), pg_temp.expect(text, text, text) TO app_user;
SET LOCAL ROLE app_user;
SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-0000000000f1', true),
       set_config('app.aal', 'aal2', true);
SELECT pg_temp.expect('duplicate', pg_temp.try(
  $$SELECT app.duplicate_event('bbbbbbbb-0000-4000-8000-0000000000f1', 'present-copy', 'Copy')$$), 'ok');
RESET ROLE;

SELECT pg_temp.expect('copied presentation',
  (SELECT string_agg(format('%s|%s|%s|%s|%s|%s|%s|%s', t.name, t.label, t.label_tone,
      t.category, t.regular_price_minor,
      (SELECT a.name FROM ticket_types a WHERE a.id = t.show_after_ticket_id),
      (SELECT f.label || '@' || (f.event_id = t.event_id) FROM form_fields f WHERE f.id = t.show_if_field_id),
      array_to_string(t.show_if_values, ',')), ' / ' ORDER BY t.position)
     FROM ticket_types t JOIN events e ON e.id = t.event_id
    WHERE e.slug = 'present-copy'),
  'Early|Early Bird|2|Passes|50000||Your work@true|student / Regular|||||Early|Your work@true|student');
-- Nothing in the copy points back at the original.
SELECT pg_temp.expect('own rows', (SELECT count(*)::text
    FROM ticket_types t JOIN events e ON e.id = t.event_id
   WHERE e.slug = 'present-copy'
     AND (t.show_after_ticket_id IN (SELECT id FROM ticket_types WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000f1')
          OR t.show_if_field_id IN (SELECT id FROM form_fields WHERE event_id = 'bbbbbbbb-0000-4000-8000-0000000000f1'))),
  '0');

ROLLBACK;
