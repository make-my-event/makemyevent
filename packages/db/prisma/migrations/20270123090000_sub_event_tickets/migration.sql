-- Sub-events, part 3: a sub-event's ticket names its main event ("Part of
-- TRIBE 1.0") in My tickets and on the ticket page. Both functions are
-- otherwise as they were: my_tickets (20261204120000_remove_event) gains a
-- column, so it is dropped and made again; ticket_view
-- (20270103090000_group_guests) gains event.partOf.

DROP FUNCTION app.my_tickets(uuid);
CREATE FUNCTION app.my_tickets(only_id uuid DEFAULT NULL)
  RETURNS TABLE (
    id uuid,
    event_id uuid,
    event_title text,
    event_status text,
    starts_at timestamptz,
    ends_at timestamptz,
    time_zone text,
    format text,
    venue_name text,
    venue_address text,
    online_url text,
    poster_path text,
    ticket_key_version integer,
    ticket_name text,
    ticket_code text,
    attendee_name text,
    status text,
    part_of text
  )
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT r.id, e.id, e.title, e.status, e.starts_at, e.ends_at, e.time_zone,
      e.format, e.venue_name, e.venue_address,
      CASE WHEN r.status = 'confirmed' AND e.status <> 'cancelled'
        THEN e.online_url END,
      e.poster_path, e.ticket_key_version,
      t.name, r.ticket_code, r.attendee_name, r.status,
      (SELECT m.title FROM public.events m
        WHERE m.id = e.parent_id AND m.removed_at IS NULL)
    FROM public.registrations r
    JOIN public.events e ON e.id = r.event_id
    JOIN public.ticket_types t ON t.id = r.ticket_type_id
    WHERE r.user_id = app.current_user_id()
      AND e.removed_at IS NULL
      AND (only_id IS NULL OR r.id = only_id)
    ORDER BY e.starts_at DESC NULLS FIRST, r.created_at DESC, r.id
    LIMIT 500
  $$;

REVOKE ALL ON FUNCTION app.my_tickets(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_tickets(uuid) TO app_user;

CREATE OR REPLACE FUNCTION app.ticket_view(target_registration uuid, target_event uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $$
    WITH printed AS (
      -- The form fields this ticket's design prints.
      SELECT DISTINCT (l -> 'source' ->> 'fieldId') AS field_id
      FROM public.registrations r
      JOIN public.ticket_designs d ON d.ticket_type_id = r.ticket_type_id
      CROSS JOIN LATERAL jsonb_array_elements(d.layers) l
      WHERE r.id = target_registration
        AND l -> 'source' ->> 'type' = 'question'
    )
    SELECT jsonb_build_object(
      'attendeeName', r.attendee_name,
      'ticketCode', r.ticket_code,
      'status', r.status,
      'ticketName', t.name,
      -- Group Guests: their group, while groups are on (named, or by number).
      'group', (
        SELECT coalesce(g.name, 'Group ' || (g.position + 1))
        FROM public.event_groups g
        WHERE g.id = r.group_id AND e.groups_enabled AND r.status = 'confirmed'
      ),
      'design', (
        SELECT jsonb_build_object('base', d.base, 'accent', d.accent, 'layers', d.layers,
          'image', d.image_path, 'tone', d.image_tone)
        FROM public.ticket_designs d WHERE d.ticket_type_id = t.id
      ),
      'event', jsonb_build_object(
        'title', e.title,
        'startsAt', e.starts_at,
        'endsAt', e.ends_at,
        'timeZone', e.time_zone,
        'format', e.format,
        'venueName', e.venue_name,
        'venueAddress', e.venue_address,
        'keyVersion', e.ticket_key_version,
        -- A sub-event's main event, named on the ticket (20270121090000).
        'partOf', (
          SELECT m.title FROM public.events m
           WHERE m.id = e.parent_id AND m.removed_at IS NULL
        )
      ),
      'questions', (
        SELECT coalesce(jsonb_agg(jsonb_build_object(
          'id', f.id, 'kind', f.kind, 'core', f.core, 'label', f.label,
          'placeholder', f.placeholder, 'help', f.help,
          'required', f.required, 'settings', f.settings, 'showIf', f.show_if
        )), '[]'::jsonb)
        FROM public.form_fields f
        WHERE f.event_id = e.id AND f.id::text IN (SELECT field_id FROM printed)
      ),
      'answers', (
        SELECT coalesce(jsonb_object_agg(a.field_id, jsonb_build_object(
          'value', a.value, 'otherText', a.other_text
        )), '{}'::jsonb)
        FROM public.registration_answers a
        WHERE a.registration_id = r.id
          AND a.field_id::text IN (SELECT field_id FROM printed)
      )
    )
    FROM public.registrations r
    JOIN public.ticket_types t ON t.id = r.ticket_type_id AND t.event_id = r.event_id
    JOIN public.events e ON e.id = r.event_id
    WHERE r.id = target_registration AND r.event_id = target_event
  $$;
