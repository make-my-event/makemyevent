-- The event's status, as one dropdown sets it: Draft, Published, Completed,
-- Cancelled. Which change is allowed is decided here, so no screen or script
-- can skip a rule:
--
--   draft      -> published
--   published  -> draft       only while nobody holds or is buying a place
--   published  -> completed   registration closes
--   completed  -> published   only while the event's end is still ahead
--   published, completed -> cancelled   final
--
-- Every change is already written to the audit log (events_audit_publish).

ALTER TABLE "events" DROP CONSTRAINT "events_status";
ALTER TABLE "events" ADD CONSTRAINT "events_status"
  CHECK (status IN ('draft', 'published', 'completed', 'cancelled'));

-- Definer: it counts registrations and orders whoever is asking, so a rule
-- can't be passed by someone who can't see them all.
CREATE FUNCTION app.check_status_change() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF NEW.status = OLD.status THEN
    RETURN NEW;
  END IF;
  IF OLD.status = 'cancelled' THEN
    RAISE EXCEPTION 'status: cancelled is final' USING ERRCODE = 'P0001';
  END IF;

  IF OLD.status = 'draft' AND NEW.status = 'published' THEN
    RETURN NEW;
  ELSIF OLD.status = 'published' AND NEW.status = 'draft' THEN
    IF EXISTS (
         SELECT 1 FROM public.registrations r
          WHERE r.event_id = NEW.id AND r.status <> 'cancelled')
       OR EXISTS (
         SELECT 1 FROM public.orders o
          WHERE o.event_id = NEW.id
            AND o.status IN ('pending', 'paid', 'paid_no_place')) THEN
      RAISE EXCEPTION 'status: has guests' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  ELSIF OLD.status = 'published' AND NEW.status IN ('completed', 'cancelled') THEN
    RETURN NEW;
  ELSIF OLD.status = 'completed' AND NEW.status = 'published' THEN
    IF NEW.ends_at IS NULL OR now() >= NEW.ends_at THEN
      RAISE EXCEPTION 'status: already over' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  ELSIF OLD.status = 'completed' AND NEW.status = 'cancelled' THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'status: not allowed' USING ERRCODE = 'P0001';
END
$$;
REVOKE ALL ON FUNCTION app.check_status_change() FROM PUBLIC;

CREATE TRIGGER events_status_change
  BEFORE UPDATE OF status ON "events"
  FOR EACH ROW EXECUTE FUNCTION app.check_status_change();

-- published_at is when it first went public from a draft. Reopening a
-- completed event keeps it: registration opens from it, and must not move.
CREATE OR REPLACE FUNCTION app.stamp_publish() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- Made a draft. Publishing is a change made later, through the checks
    -- here, never a column set on the way in.
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'an event starts as a draft' USING ERRCODE = 'P0001';
    END IF;
    NEW.published_at := NULL;
  ELSIF NEW.status = 'published' AND OLD.status = 'draft' THEN
    NEW.published_at := now();
  ELSE
    NEW.published_at := OLD.published_at;
  END IF;
  RETURN NEW;
END
$$;

-- A completed event takes no one new: the same refusal as registration
-- having closed. Otherwise as 20261201090000_paid_checkout wrote it.
CREATE OR REPLACE FUNCTION app.registration_gate(ev public.events, tk public.ticket_types)
  RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  opens timestamptz := coalesce(ev.registration_opens_at, ev.published_at);
  closes timestamptz := coalesce(ev.registration_closes_at, ev.starts_at);
BEGIN
  IF ev.status = 'cancelled' THEN
    RAISE EXCEPTION 'registration: cancelled' USING ERRCODE = 'P0001';
  END IF;
  IF ev.status = 'completed' THEN
    RAISE EXCEPTION 'registration: closed' USING ERRCODE = 'P0001';
  END IF;
  IF opens IS NOT NULL AND now() < opens THEN
    RAISE EXCEPTION 'registration: not open' USING ERRCODE = 'P0001';
  END IF;
  IF closes IS NOT NULL AND now() >= closes THEN
    RAISE EXCEPTION 'registration: closed' USING ERRCODE = 'P0001';
  END IF;
  IF ev.registration_paused_at IS NOT NULL THEN
    RAISE EXCEPTION 'registration: paused' USING ERRCODE = 'P0001';
  END IF;
  IF tk.closed_at IS NOT NULL THEN
    RAISE EXCEPTION 'registration: ticket closed' USING ERRCODE = 'P0001';
  END IF;
  IF tk.invite_only THEN
    RAISE EXCEPTION 'registration: invite only' USING ERRCODE = 'P0001';
  END IF;
END
$$;

-- When a guest was told the event is cancelled. Set once per guest, so a
-- send that stopped part-way carries on from where it was and nobody gets
-- the email twice.
ALTER TABLE "registrations" ADD COLUMN "cancel_notice_sent_at" timestamptz;
GRANT UPDATE (cancel_notice_sent_at) ON "registrations" TO app_user;

-- The guests still to be told, for the "send the rest" count.
CREATE INDEX "registrations_cancel_notice_due_idx"
  ON "registrations" (event_id)
  WHERE cancel_notice_sent_at IS NULL AND status <> 'cancelled';
