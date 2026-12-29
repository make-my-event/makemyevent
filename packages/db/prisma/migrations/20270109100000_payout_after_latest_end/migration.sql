-- Payouts wait for the latest end an event has had since it sold (security
-- audit 2026-12-29). app.withdrawal_opens_at read the event's live dates,
-- which its managers may edit at any time, so moving a sold event into the
-- past opened its withdrawal before the event happened, and moving it back
-- left the request standing.
--
-- Now, once an event has orders, every change to its dates keeps the latest
-- end it has had (latest_sold_end_at), and the wait runs from the later of
-- that and the current end. Guests still see the new dates; bringing an
-- event forward only leaves its money waiting for the end it had. Moving it
-- later moves the wait later, as before. Each change after a sale goes in
-- the audit log (event.dates).

ALTER TABLE public.events ADD COLUMN latest_sold_end_at timestamptz;

COMMENT ON COLUMN public.events.latest_sold_end_at IS
  'The latest end (ends_at, else starts_at) the event has had since it had
   orders; only the trigger app.keep_sold_end sets it. Withdrawals wait for
   the later of this and the current end.';

-- Events with orders today start from their dates as they are.
UPDATE public.events e
   SET latest_sold_end_at = coalesce(e.ends_at, e.starts_at)
 WHERE EXISTS (SELECT 1 FROM public.orders o
                WHERE o.event_id = e.id
                  AND o.status IN ('pending', 'paid', 'paid_no_place'));

-- Runs as its owner: whoever edits the dates may not see the event's
-- orders (they need finance access) nor write the audit log.
CREATE FUNCTION app.keep_sold_end() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF NEW.starts_at IS NOT DISTINCT FROM OLD.starts_at
     AND NEW.ends_at IS NOT DISTINCT FROM OLD.ends_at THEN
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM public.orders o
              WHERE o.event_id = OLD.id
                AND o.status IN ('pending', 'paid', 'paid_no_place')) THEN
    NEW.latest_sold_end_at := greatest(OLD.latest_sold_end_at,
      coalesce(OLD.ends_at, OLD.starts_at), coalesce(NEW.ends_at, NEW.starts_at));
    INSERT INTO public.audit_log (event_id, action, target_id, details)
    VALUES (OLD.id, 'event.dates', OLD.id::text, jsonb_build_object(
      'from', jsonb_build_object('starts_at', OLD.starts_at, 'ends_at', OLD.ends_at),
      'to', jsonb_build_object('starts_at', NEW.starts_at, 'ends_at', NEW.ends_at)));
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.keep_sold_end() FROM PUBLIC;

CREATE TRIGGER events_keep_sold_end
  BEFORE UPDATE OF starts_at, ends_at ON public.events
  FOR EACH ROW EXECUTE FUNCTION app.keep_sold_end();

-- As 20261214090000_withdrawals wrote it, from the later end.
CREATE OR REPLACE FUNCTION app.withdrawal_opens_at(target uuid) RETURNS timestamptz
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT greatest(coalesce(e.ends_at, e.starts_at), e.latest_sold_end_at)
      + CASE WHEN app.paid_out_before(e.id) THEN interval '24 hours'
          ELSE interval '72 hours' END
    FROM public.events e WHERE e.id = target
  $$;
