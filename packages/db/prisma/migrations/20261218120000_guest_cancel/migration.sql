-- ---------------------------------------------------------------------------
-- A guest cancels their own place, from their ticket page (Eventbrite's
-- "Cancel order" for a free registration; Luma lets a guest leave a waiting
-- list at any time).
--
-- Allowed: a free or complimentary place, or any place on a waiting list, before the event
-- starts, not yet checked in. Not by the guest: a paid place (a refund is
-- the host's to give), or one member of a team (it registered together).
-- The place is cancelled, as the team's Cancel does, and recorded in the
-- audit log; the app then emails the guest and the host and moves the
-- waiting list on.
--
-- Called as a visitor, by the registration and event from the page's signed
-- link, as app.ticket_view is.
-- ---------------------------------------------------------------------------

CREATE FUNCTION app.cancel_self(p_registration uuid, p_event uuid)
  RETURNS TABLE (was_waiting boolean, attendee_name text, attendee_email text,
    ticket_name text, event_title text, starts_at timestamptz,
    time_zone text, host_email text)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  ev public.events%ROWTYPE;
  r public.registrations%ROWTYPE;
  tk public.ticket_types%ROWTYPE;
BEGIN
  -- The event first, as every change to places takes it.
  SELECT * INTO ev FROM public.events e WHERE e.id = p_event FOR NO KEY UPDATE;
  SELECT * INTO r FROM public.registrations x
   WHERE x.id = p_registration AND x.event_id = p_event FOR UPDATE;
  IF NOT FOUND OR r.status = 'cancelled' THEN
    RAISE EXCEPTION 'cancel: gone' USING ERRCODE = 'P0001';
  END IF;
  IF ev.status <> 'published'
     OR (ev.starts_at IS NOT NULL AND now() >= ev.starts_at) THEN
    RAISE EXCEPTION 'cancel: started' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM public.check_ins c WHERE c.registration_id = r.id) THEN
    RAISE EXCEPTION 'cancel: checked in' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO tk FROM public.ticket_types t WHERE t.id = r.ticket_type_id;
  IF r.status <> 'waitlisted' THEN
    IF r.team_name IS NOT NULL THEN
      RAISE EXCEPTION 'cancel: team' USING ERRCODE = 'P0001';
    END IF;
    IF (tk.price_minor <> 0 AND r.paid_how IS DISTINCT FROM 'complimentary')
       OR r.paid_amount_minor IS NOT NULL
       OR EXISTS (SELECT 1 FROM public.orders o
                   WHERE o.registration_id = r.id OR o.id = r.booking_id) THEN
      RAISE EXCEPTION 'cancel: paid' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  UPDATE public.registrations SET status = 'cancelled' WHERE id = r.id;
  INSERT INTO public.audit_log (event_id, action, target_id, details)
  VALUES (p_event, 'guest.self_cancel', r.id::text,
    jsonb_build_object('ticket', r.ticket_type_id, 'was', r.status));

  RETURN QUERY
    SELECT r.status = 'waitlisted', r.attendee_name, r.attendee_email, tk.name,
           ev.title, ev.starts_at, ev.time_zone, u.email
      FROM public.users u WHERE u.id = ev.host_user_id;
END
$$;

-- What the ticket page needs to offer Cancel: the same rules, without
-- changing anything. Null when the guest can't cancel it themselves.
CREATE FUNCTION app.can_cancel_self(p_registration uuid, p_event uuid)
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT r.status <> 'cancelled'
       AND e.status = 'published'
       AND (e.starts_at IS NULL OR now() < e.starts_at)
       AND NOT EXISTS (SELECT 1 FROM public.check_ins c WHERE c.registration_id = r.id)
       AND (r.status = 'waitlisted'
            OR (r.team_name IS NULL
                AND (t.price_minor = 0 OR r.paid_how = 'complimentary')
                AND r.paid_amount_minor IS NULL
                AND NOT EXISTS (SELECT 1 FROM public.orders o
                                 WHERE o.registration_id = r.id OR o.id = r.booking_id)))
      FROM public.registrations r
      JOIN public.events e ON e.id = r.event_id
      JOIN public.ticket_types t ON t.id = r.ticket_type_id
     WHERE r.id = p_registration AND r.event_id = p_event
  $$;

REVOKE ALL ON FUNCTION app.cancel_self(uuid, uuid),
  app.can_cancel_self(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.cancel_self(uuid, uuid),
  app.can_cancel_self(uuid, uuid) TO app_user;
