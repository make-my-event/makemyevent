-- Event finance (20261213090000_event_finance): who may see an event's
-- money, and so its orders. The event's own owner, admins and organizers,
-- and its organization's owner and admins; never a volunteer, an
-- organization's organizer or volunteer, or anyone else. Rolled back.
BEGIN;

INSERT INTO users (id, email, display_name) VALUES
  ('aaaaaaaa-0000-4000-8000-000000000081', 'fin-host@test.local', 'Host'),
  ('aaaaaaaa-0000-4000-8000-000000000082', 'fin-admin@test.local', 'Event admin'),
  ('aaaaaaaa-0000-4000-8000-000000000083', 'fin-organizer@test.local', 'Event organizer'),
  ('aaaaaaaa-0000-4000-8000-000000000084', 'fin-volunteer@test.local', 'Event volunteer'),
  ('aaaaaaaa-0000-4000-8000-000000000085', 'fin-org-owner@test.local', 'Org owner'),
  ('aaaaaaaa-0000-4000-8000-000000000086', 'fin-org-admin@test.local', 'Org admin'),
  ('aaaaaaaa-0000-4000-8000-000000000087', 'fin-org-organizer@test.local', 'Org organizer'),
  ('aaaaaaaa-0000-4000-8000-000000000088', 'fin-org-volunteer@test.local', 'Org volunteer'),
  ('aaaaaaaa-0000-4000-8000-000000000089', 'fin-outsider@test.local', 'Outsider'),
  ('aaaaaaaa-0000-4000-8000-00000000008a', 'fin-buyer@test.local', 'Buyer');

INSERT INTO organizations (id, owner_user_id, handle, name) VALUES
  ('dddddddd-0000-4000-8000-000000000081', 'aaaaaaaa-0000-4000-8000-000000000085',
   'fin-check-org', 'Finance check');
INSERT INTO organization_members
  (organization_id, email, display_name, role, user_id, joined_at) VALUES
  ('dddddddd-0000-4000-8000-000000000081', 'fin-org-admin@test.local', 'Org admin',
   'admin', 'aaaaaaaa-0000-4000-8000-000000000086', now()),
  ('dddddddd-0000-4000-8000-000000000081', 'fin-org-organizer@test.local', 'Org organizer',
   'organizer', 'aaaaaaaa-0000-4000-8000-000000000087', now()),
  ('dddddddd-0000-4000-8000-000000000081', 'fin-org-volunteer@test.local', 'Org volunteer',
   'volunteer', 'aaaaaaaa-0000-4000-8000-000000000088', now());

INSERT INTO events (id, host_user_id, organization_id, slug, title, currency) VALUES
  ('bbbbbbbb-0000-4000-8000-000000000081', 'aaaaaaaa-0000-4000-8000-000000000081',
   'dddddddd-0000-4000-8000-000000000081', 'fin-check', 'Finance', 'INR');
INSERT INTO event_members (event_id, email, display_name, role, user_id, joined_at) VALUES
  ('bbbbbbbb-0000-4000-8000-000000000081', 'fin-admin@test.local', 'Event admin',
   'admin', 'aaaaaaaa-0000-4000-8000-000000000082', now()),
  ('bbbbbbbb-0000-4000-8000-000000000081', 'fin-organizer@test.local', 'Event organizer',
   'organizer', 'aaaaaaaa-0000-4000-8000-000000000083', now()),
  ('bbbbbbbb-0000-4000-8000-000000000081', 'fin-volunteer@test.local', 'Event volunteer',
   'volunteer', 'aaaaaaaa-0000-4000-8000-000000000084', now());

-- A paid ticket needs a required phone question every guest sees.
UPDATE form_fields SET required = true
 WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000081' AND kind = 'phone';
INSERT INTO ticket_types (id, event_id, name, price_minor) VALUES
  ('cccccccc-0000-4000-8000-000000000081', 'bbbbbbbb-0000-4000-8000-000000000081',
   'Paid', 50000);

-- One order, still being paid: ₹500, the guest paying the fee on top.
INSERT INTO orders (event_id, ticket_type_id, user_id, purchaser_name,
  purchaser_email, purchaser_phone, currency, fee_paid_by, price_minor,
  gateway_fee_minor, platform_fee_minor, total_minor, organizer_share_minor,
  expires_at) VALUES
  ('bbbbbbbb-0000-4000-8000-000000000081', 'cccccccc-0000-4000-8000-000000000081',
   'aaaaaaaa-0000-4000-8000-00000000008a', 'Buyer', 'fin-buyer@test.local',
   '+919999999999', 'INR', 'guest', 50000, 1180, 820, 52000, 50000,
   now() + interval '10 minutes');

CREATE FUNCTION pg_temp.expect(what text, got text, wanted text) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  IF got IS DISTINCT FROM wanted THEN
    RAISE EXCEPTION '%: got %, wanted %', what, got, wanted;
  END IF;
END
$$;

-- As one person, signed in with both steps: their finance access, and how
-- many of the event's orders they can read.
CREATE FUNCTION pg_temp.sees(who text) RETURNS text
  LANGUAGE plpgsql AS $$
DECLARE
  access boolean;
  orders integer;
BEGIN
  PERFORM set_config('app.user_id', who, true), set_config('app.aal', 'aal2', true);
  SET LOCAL ROLE app_user;
  access := app.finance_access('bbbbbbbb-0000-4000-8000-000000000081');
  SELECT count(*) INTO orders FROM orders
   WHERE event_id = 'bbbbbbbb-0000-4000-8000-000000000081';
  RESET ROLE;
  RETURN access || ' ' || orders;
END
$$;

SELECT pg_temp.expect('event owner',
  pg_temp.sees('aaaaaaaa-0000-4000-8000-000000000081'), 'true 1');
SELECT pg_temp.expect('event admin',
  pg_temp.sees('aaaaaaaa-0000-4000-8000-000000000082'), 'true 1');
SELECT pg_temp.expect('event organizer',
  pg_temp.sees('aaaaaaaa-0000-4000-8000-000000000083'), 'true 1');
SELECT pg_temp.expect('event volunteer',
  pg_temp.sees('aaaaaaaa-0000-4000-8000-000000000084'), 'false 0');
SELECT pg_temp.expect('org owner',
  pg_temp.sees('aaaaaaaa-0000-4000-8000-000000000085'), 'true 1');
SELECT pg_temp.expect('org admin',
  pg_temp.sees('aaaaaaaa-0000-4000-8000-000000000086'), 'true 1');
SELECT pg_temp.expect('org organizer',
  pg_temp.sees('aaaaaaaa-0000-4000-8000-000000000087'), 'false 0');
SELECT pg_temp.expect('org volunteer',
  pg_temp.sees('aaaaaaaa-0000-4000-8000-000000000088'), 'false 0');
SELECT pg_temp.expect('outsider',
  pg_temp.sees('aaaaaaaa-0000-4000-8000-000000000089'), 'false 0');
-- The buyer reads their own order, and has no finance access.
SELECT pg_temp.expect('buyer',
  pg_temp.sees('aaaaaaaa-0000-4000-8000-00000000008a'), 'false 1');

-- Money needs the second step: the event admin with one step only.
SELECT set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-000000000082', true),
       set_config('app.aal', 'aal1', true);
SET LOCAL ROLE app_user;
SELECT pg_temp.expect('one step only',
  app.finance_access('bbbbbbbb-0000-4000-8000-000000000081')::text, 'false');
RESET ROLE;

ROLLBACK;
