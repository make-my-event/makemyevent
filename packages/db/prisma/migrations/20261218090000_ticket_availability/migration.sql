-- ---------------------------------------------------------------------------
-- When a ticket is available
--
-- ticket_types
--   available_from    registering for it opens then (Tito's "Available
--                     from"); empty follows the event's registration window
--   available_until   and closes then ("Available until")
--   hide_unavailable  outside those dates it is left off the event page,
--                     rather than shown as "Available from …" / "No longer
--                     available" (Tito's and Checkout Page's choice)
--
-- The event's own registration window still applies: a ticket is open only
-- where the two overlap. "Close sales" (closed_at) still wins over both.
--
-- app.registration_gate checks them under the event's lock, against the
-- database's clock, for free registrations and paid checkouts alike. A paid
-- order begun inside the window keeps its place until it ends, as any held
-- place does: settling it doesn't ask the window again.
-- ---------------------------------------------------------------------------

ALTER TABLE "ticket_types"
  ADD COLUMN "available_from" timestamptz,
  ADD COLUMN "available_until" timestamptz,
  ADD COLUMN "hide_unavailable" boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT "ticket_types_available" CHECK (
    (available_from IS NULL OR available_until IS NULL
      OR available_from < available_until)
    AND (NOT hide_unavailable
      OR available_from IS NOT NULL OR available_until IS NOT NULL));

GRANT INSERT (available_from, available_until, hide_unavailable),
  UPDATE (available_from, available_until, hide_unavailable)
  ON "ticket_types" TO app_user;

DROP TRIGGER ticket_types_touch_updated_at ON "ticket_types";
CREATE TRIGGER ticket_types_touch_updated_at
  BEFORE UPDATE OF name, price_minor, capacity, max_per_person,
    waitlist_enabled, invite_only, closed_at, position, booking, team_min,
    team_max, available_from, available_until, hide_unavailable
  ON "ticket_types"
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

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
  IF tk.available_from IS NOT NULL AND now() < tk.available_from THEN
    RAISE EXCEPTION 'registration: ticket not yet' USING ERRCODE = 'P0001';
  END IF;
  IF tk.available_until IS NOT NULL AND now() >= tk.available_until THEN
    RAISE EXCEPTION 'registration: ticket ended' USING ERRCODE = 'P0001';
  END IF;
  IF tk.invite_only THEN
    RAISE EXCEPTION 'registration: invite only' USING ERRCODE = 'P0001';
  END IF;
END
$$;
