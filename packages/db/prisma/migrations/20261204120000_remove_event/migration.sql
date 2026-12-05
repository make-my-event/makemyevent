-- Removing an event that has run its course: completed, cancelled, or
-- published with its end in the past. A draft is still deleted outright
-- (events_delete); an event that has had guests can't be, since its orders,
-- ledger and audit log must stay.
--
-- So removing it:
--   * erases its guests' personal data: every guest without a payment, with
--     their answers and check-ins; the answers and check-ins of those who
--     paid; the team; invitations; the blocklist;
--   * keeps what the law and reconciliation need: orders, their guests'
--     rows, the ledger, payment events, the audit log; and
--   * hides the event from everyone, its page and lists included (its
--     address answers "not found", which says it may have been taken down).
-- It can't be undone.

ALTER TABLE "events" ADD COLUMN "removed_at" timestamptz;

-- Nobody sees a removed event: not the public, not its team.
ALTER POLICY events_select ON "events"
  USING (
    removed_at IS NULL AND (
      status <> 'draft'
      OR (host_user_id = app.current_user_id()
          AND (app.has_two_step() OR app.nobody_in(id)))
      OR app.on_team(id)
    )
  );

-- Only its owner, at the second step. Definer: it erases rows its owner
-- could not delete one by one (guests are never deleted otherwise).
CREATE FUNCTION app.remove_event(target uuid) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  ev public.events;
  erased integer;
  kept integer;
BEGIN
  SELECT * INTO ev FROM public.events e WHERE e.id = target FOR UPDATE;
  IF NOT FOUND OR ev.removed_at IS NOT NULL
     OR ev.host_user_id IS DISTINCT FROM app.current_user_id() THEN
    RAISE EXCEPTION 'remove: not yours' USING ERRCODE = 'P0001';
  END IF;
  IF NOT app.has_two_step() THEN
    RAISE EXCEPTION 'remove: two-step' USING ERRCODE = 'P0001';
  END IF;
  IF NOT (
       ev.status IN ('completed', 'cancelled')
       OR (ev.status = 'published'
           AND coalesce(ev.ends_at, ev.starts_at) < now())) THEN
    RAISE EXCEPTION 'remove: not over' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM public.orders o
              WHERE o.event_id = target AND o.status = 'pending') THEN
    RAISE EXCEPTION 'remove: payment in progress' USING ERRCODE = 'P0001';
  END IF;

  -- Guests with no payment go, with their answers and check-ins.
  DELETE FROM public.registrations r
   WHERE r.event_id = target
     AND NOT EXISTS (SELECT 1 FROM public.orders o WHERE o.registration_id = r.id);
  GET DIAGNOSTICS erased = ROW_COUNT;
  -- Those who paid stay, for their order; what they answered goes.
  DELETE FROM public.registration_answers a WHERE a.event_id = target;
  DELETE FROM public.check_ins c WHERE c.event_id = target;
  SELECT count(*) INTO kept FROM public.registrations r WHERE r.event_id = target;

  DELETE FROM public.event_members m WHERE m.event_id = target;
  DELETE FROM public.ticket_invites i WHERE i.event_id = target;
  DELETE FROM public.blocked_contacts b WHERE b.event_id = target;

  UPDATE public.events SET removed_at = now(), listed = false WHERE id = target;

  INSERT INTO public.audit_log (event_id, actor_id, action, target_id, details)
  VALUES (target, app.current_user_id(), 'event.removed', target::text,
    jsonb_build_object('status', ev.status, 'guests_erased', erased,
      'paid_guests_kept', kept));
  RETURN erased;
END
$$;
REVOKE ALL ON FUNCTION app.remove_event(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.remove_event(uuid) TO app_user;

-- A guest who paid keeps their row, but the event is gone from their
-- tickets. Otherwise as 20261126090000_guest_tickets wrote it.
CREATE OR REPLACE FUNCTION app.my_tickets(only_id uuid DEFAULT NULL)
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
    status text
  )
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT r.id, e.id, e.title, e.status, e.starts_at, e.ends_at, e.time_zone,
      e.format, e.venue_name, e.venue_address,
      CASE WHEN r.status = 'confirmed' AND e.status <> 'cancelled'
        THEN e.online_url END,
      e.poster_path, e.ticket_key_version,
      t.name, r.ticket_code, r.attendee_name, r.status
    FROM public.registrations r
    JOIN public.events e ON e.id = r.event_id
    JOIN public.ticket_types t ON t.id = r.ticket_type_id
    WHERE r.user_id = app.current_user_id()
      AND e.removed_at IS NULL
      AND (only_id IS NULL OR r.id = only_id)
    ORDER BY e.starts_at DESC NULLS FIRST, r.created_at DESC, r.id
    LIMIT 500
  $$;
