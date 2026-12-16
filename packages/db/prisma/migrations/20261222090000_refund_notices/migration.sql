-- The email telling a buyer their refund is on its way: sent once Cashfree
-- has taken the refund (or paid it), never for one Cashfree turned down,
-- and marked here once sent so it goes once. The sweep sends any a crash
-- left unsent, for a fortnight; an older one isn't news any more.

ALTER TABLE "refunds" ADD COLUMN "notified_at" timestamptz;

CREATE INDEX "refunds_unnotified_idx" ON "refunds" ("created_at")
  WHERE notified_at IS NULL;

-- Refunds whose email is due, with what it says. A buyer's places are named
-- by the guest each was for.
CREATE FUNCTION app.refund_notices_due(n integer)
  RETURNS TABLE (refund_id uuid, event_id uuid, event_title text,
    starts_at timestamptz, time_zone text, reason text, amount_minor bigint,
    currency text, purchaser_name text, purchaser_email text,
    host_email text, guests text[], whole boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT r.id, e.id, e.title, e.starts_at, e.time_zone, r.reason,
           r.amount_minor, r.currency, o.purchaser_name, o.purchaser_email,
           u.email,
           ARRAY(SELECT coalesce(g.attendee_name, o.purchaser_name)
                 FROM public.refund_places rp
                 LEFT JOIN public.registrations g ON g.id = rp.registration_id
                 WHERE rp.refund_id = r.id ORDER BY rp.seat),
           o.refunded_places >= o.quantity
    FROM public.refunds r
    JOIN public.orders o ON o.id = r.order_id
    JOIN public.events e ON e.id = r.event_id
    JOIN public.users u ON u.id = e.host_user_id
    WHERE r.notified_at IS NULL
      AND r.created_at > now() - interval '14 days'
      AND (r.status = 'succeeded'
           OR (r.status = 'pending' AND r.sent_at IS NOT NULL))
    ORDER BY r.created_at
    LIMIT greatest(1, least(n, 500))
  $$;
REVOKE ALL ON FUNCTION app.refund_notices_due(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.refund_notices_due(integer) TO app_payments;

-- Marks a refund's email sent. True the first time only.
CREATE FUNCTION app.refund_noticed(p_refund uuid) RETURNS boolean
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    WITH done AS (
      UPDATE public.refunds SET notified_at = now()
      WHERE id = p_refund AND notified_at IS NULL
      RETURNING 1
    )
    SELECT EXISTS (SELECT 1 FROM done)
  $$;
REVOKE ALL ON FUNCTION app.refund_noticed(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.refund_noticed(uuid) TO app_payments;

-- ---------------------------------------------------------------------------
-- The event-cancelled notice, now that cancelling refunds
-- ---------------------------------------------------------------------------

-- Cancelling an event refunds its paid places, and a refunded place is
-- cancelled. Those guests must still be told the event is off, so the
-- notice goes to every place not cancelled and to every place cancelled by
-- the event's own refund. A place whose guest is the buyer is marked
-- `buyer_told`: the refund email already says the event is cancelled.
--
-- For those who manage the event (the Guests and cancel pages), who may
-- not have finance access: this reads the refunds for them, giving only
-- which places and whether the guest is the buyer.
CREATE FUNCTION app.cancel_notices_due(target uuid, n integer)
  RETURNS TABLE (registration_id uuid, attendee_name text,
    attendee_email text, source text, buyer_told boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT g.id, g.attendee_name, g.attendee_email, g.source,
           coalesce(lower(o.purchaser_email) = lower(g.attendee_email), false)
    FROM public.registrations g
    LEFT JOIN public.refund_places rp ON rp.registration_id = g.id
    LEFT JOIN public.refunds f
      ON f.id = rp.refund_id AND f.reason = 'event_cancelled'
    LEFT JOIN public.orders o ON o.id = f.order_id
    WHERE app.manages_event(target)
      AND g.event_id = target
      AND g.cancel_notice_sent_at IS NULL
      AND (g.status <> 'cancelled' OR f.id IS NOT NULL)
    ORDER BY g.id
    LIMIT greatest(1, least(n, 100000))
  $$;
REVOKE ALL ON FUNCTION app.cancel_notices_due(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.cancel_notices_due(uuid, integer) TO app_user;

-- The refunded-place guard read refund_places as the person updating, so
-- someone who manages the event without finance access (who can't see
-- refunds) slipped past it. It reads them as itself now.
CREATE OR REPLACE FUNCTION app.refunded_place_stays_cancelled() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF OLD.status = 'cancelled' AND NEW.status <> 'cancelled'
     AND EXISTS (SELECT 1 FROM public.refund_places p
                 WHERE p.registration_id = OLD.id) THEN
    RAISE EXCEPTION 'refund: refunded place' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.refunded_place_stays_cancelled() FROM PUBLIC;
