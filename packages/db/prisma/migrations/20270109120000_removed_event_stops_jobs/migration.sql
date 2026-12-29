-- Removing an event stops what was scheduled for it (security audit
-- 2026-12-29). app.remove_event erased check-ins and hid the event, but left
-- its post-event emails and certificates scheduled, and their jobs check only
-- that the event is published: a "sorry we missed you" then went to paid
-- guests who had attended (their check-ins were erased), and certificates
-- were still issued for an event promised hidden.
--
-- Now removing turns those schedules off, and the jobs can read removed_at
-- and skip a removed event, should anything turn one on again. remove_event
-- is otherwise as 20261204120000_remove_event wrote it.

CREATE OR REPLACE FUNCTION app.remove_event(target uuid) RETURNS integer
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

  -- Nothing more goes out for it: emails and certificates waiting to send,
  -- or still sending to late check-ins, stop here.
  UPDATE public.post_event_emails SET send_at = NULL
   WHERE event_id = target AND send_at IS NOT NULL;
  UPDATE public.certificates SET send_mode = NULL, send_at = NULL
   WHERE event_id = target AND send_mode IS NOT NULL;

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

GRANT SELECT (removed_at) ON public.events TO app_event_mail, app_certificates;
