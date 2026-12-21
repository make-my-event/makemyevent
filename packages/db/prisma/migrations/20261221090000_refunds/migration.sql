-- Refunds: money going back to a guest, through Cashfree.
--
-- A refund is asked for in one transaction that cancels the places it
-- covers, records it as pending, takes it off the organizer's balance and
-- writes it to the ledger and the audit log (app.make_refund). Only then is
-- Cashfree asked (lib/refunds.ts). Cashfree's own record, from the Create
-- Refund answer, its signed refund webhook or a scheduled Get Refund,
-- decides how it ends, through one idempotent step (app.settle_refund):
-- the pattern of payments (lib/settle-order.ts).
--
-- What a refund costs whom (approved 2026-12-16):
--   full   the guest gets back what they paid for those places, fees
--          included. MakeMyEvent gives back its platform fee; the organizer
--          pays the rest, the gateway fee Cashfree keeps included.
--   price  the guest gets the ticket price back; the fees they paid on top
--          are kept. Only on tickets where the guest paid the fees: where
--          the organizer absorbs them, the price is all the guest paid.
--   A paid order that got no place was never the organizer's: it is
--   refunded in full automatically and MakeMyEvent bears the gateway fee.
--   A cancelled event refunds every guest in full automatically, from the
--   organizer's balance.
--
-- Fees are for a whole order, so k of its q places carry the share
-- x * (done + k) / q - x * done / q of each amount x: whole units, and the
-- shares of every place add up to x exactly (app.share_of).
--
-- A group's places are refunded one at a time (each is a seat, 1 to q, and
-- a seat once); a team's only all together. A place passed on stays the
-- same seat. Refunded places are cancelled and can't be given back.
-- Refunds are possible for six months after payment, as Cashfree's.

-- ---------------------------------------------------------------------------
-- On each order: how much of it went back, at whose cost, for how many places
-- ---------------------------------------------------------------------------

ALTER TABLE "orders"
  ADD COLUMN "refunded_minor" bigint NOT NULL DEFAULT 0,
  ADD COLUMN "refunded_organizer_minor" bigint NOT NULL DEFAULT 0,
  ADD COLUMN "refunded_places" smallint NOT NULL DEFAULT 0;

ALTER TABLE "orders" ADD CONSTRAINT "orders_refund_check" CHECK (
  (refunded_minor = 0 AND refunded_organizer_minor = 0 AND refunded_places = 0)
  OR (status IN ('paid', 'paid_no_place')
      AND refunded_minor BETWEEN 1 AND total_minor
      AND refunded_organizer_minor BETWEEN 0 AND refunded_minor
      AND refunded_places BETWEEN 1 AND quantity)
);

-- ---------------------------------------------------------------------------
-- Refunds, and the places each one covers
-- ---------------------------------------------------------------------------

CREATE TABLE "refunds" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "order_id" uuid NOT NULL,
  "event_id" uuid NOT NULL,
  -- Pressing twice asks once: the form's key, or the automatic refund's own.
  "idempotency_key" text NOT NULL,
  -- organizer (asked on Finance), no_place, event_cancelled.
  "reason" text NOT NULL,
  -- full or price, as above.
  "kind" text NOT NULL,
  "places" smallint NOT NULL,
  -- What goes back to the guest, and what of it the organizer pays.
  "amount_minor" bigint NOT NULL,
  "organizer_minor" bigint NOT NULL,
  "currency" text NOT NULL,
  -- pending until Cashfree says SUCCESS (succeeded) or that it won't do it
  -- (failed: retried as a new attempt, with a new Cashfree refund id).
  "status" text NOT NULL DEFAULT 'pending',
  "attempt" smallint NOT NULL DEFAULT 1,
  -- Cashfree's last word: PENDING, ONHOLD, SUCCESS, CANCELLED...
  "cf_status" text,
  "cf_refund_id" text,
  "status_note" text,
  "sent_at" timestamptz,
  "decided_at" timestamptz,
  -- Who asked; null for an automatic refund.
  "requested_by" uuid,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "refunds_order_fkey" FOREIGN KEY ("order_id")
    REFERENCES "orders" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "refunds_event_fkey" FOREIGN KEY ("event_id")
    REFERENCES "events" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "refunds_requested_by_fkey" FOREIGN KEY ("requested_by")
    REFERENCES "users" ("id") ON DELETE SET NULL ON UPDATE NO ACTION,
  CONSTRAINT "refunds_idempotency_key_key" UNIQUE ("idempotency_key"),
  CONSTRAINT "refunds_key_check"
    CHECK (idempotency_key ~ '^[A-Za-z0-9_-]{16,80}$'),
  CONSTRAINT "refunds_reason_check"
    CHECK (reason IN ('organizer', 'no_place', 'event_cancelled')),
  CONSTRAINT "refunds_kind_check" CHECK (kind IN ('full', 'price')),
  CONSTRAINT "refunds_amount_check" CHECK (
    places >= 1 AND amount_minor > 0
    AND organizer_minor BETWEEN 0 AND amount_minor),
  CONSTRAINT "refunds_status_check"
    CHECK (status IN ('pending', 'succeeded', 'failed')),
  CONSTRAINT "refunds_attempt_check" CHECK (attempt BETWEEN 1 AND 99),
  CONSTRAINT "refunds_cashfree_check" CHECK (
    (cf_status IS NULL OR cf_status ~ '^[A-Z_]{1,40}$')
    AND (cf_refund_id IS NULL OR cf_refund_id ~ '^[0-9A-Za-z_-]{1,64}$')
    AND (status_note IS NULL OR length(status_note) <= 200)),
  CONSTRAINT "refunds_decided_check"
    CHECK ((status = 'pending') = (decided_at IS NULL))
);

CREATE INDEX "refunds_order_id_idx" ON "refunds" ("order_id");
CREATE INDEX "refunds_event_id_created_at_idx"
  ON "refunds" ("event_id", "created_at" DESC);
-- The sweep's queue: refunds still waiting on Cashfree, oldest first.
CREATE INDEX "refunds_pending_idx"
  ON "refunds" ("updated_at") WHERE status = 'pending';

CREATE TABLE "refund_places" (
  "order_id" uuid NOT NULL,
  "seat" smallint NOT NULL,
  "refund_id" uuid NOT NULL,
  -- The place that held the seat when it was refunded.
  "registration_id" uuid,
  CONSTRAINT "refund_places_pkey" PRIMARY KEY ("order_id", "seat"),
  CONSTRAINT "refund_places_order_fkey" FOREIGN KEY ("order_id")
    REFERENCES "orders" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "refund_places_refund_fkey" FOREIGN KEY ("refund_id")
    REFERENCES "refunds" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "refund_places_registration_fkey" FOREIGN KEY ("registration_id")
    REFERENCES "registrations" ("id") ON DELETE SET NULL ON UPDATE NO ACTION,
  CONSTRAINT "refund_places_seat_check" CHECK (seat >= 1)
);

CREATE INDEX "refund_places_refund_id_idx" ON "refund_places" ("refund_id");
CREATE INDEX "refund_places_registration_id_idx"
  ON "refund_places" ("registration_id");

-- Read by those with the event's finance access; written only through the
-- functions below.
ALTER TABLE "refunds" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "refund_places" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "refunds", "refund_places" FROM PUBLIC;
GRANT SELECT ON "refunds", "refund_places" TO app_user;
CREATE POLICY "refunds_select" ON "refunds" FOR SELECT TO app_user
  USING (app.finance_access(event_id));
CREATE POLICY "refund_places_select" ON "refund_places" FOR SELECT TO app_user
  USING (EXISTS (SELECT 1 FROM public.refunds r
                 WHERE r.id = refund_id AND app.finance_access(r.event_id)));

-- The ledger: a refund owed to a guest, then paid by Cashfree.
ALTER TABLE "ledger_entries"
  DROP CONSTRAINT "ledger_entries_account",
  ADD CONSTRAINT "ledger_entries_account" CHECK (account IN (
    'cashfree_receivable', 'gateway_fee', 'platform_fee', 'organizer_payable',
    'payout_sent', 'bank', 'cashfree_charges', 'refund_payable'));

-- A refunded place stays cancelled: its money went back.
CREATE FUNCTION app.refunded_place_stays_cancelled() RETURNS trigger
  LANGUAGE plpgsql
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
CREATE TRIGGER registrations_refunded_stay_cancelled
  BEFORE UPDATE OF status ON "registrations"
  FOR EACH ROW EXECUTE FUNCTION app.refunded_place_stays_cancelled();

-- ---------------------------------------------------------------------------
-- An order's places, by seat
-- ---------------------------------------------------------------------------

-- Each seat of a paid order and who holds it now: a place passed on is
-- followed to its new holder, the live one first. Runs as its caller, so
-- row-level security decides what a person sees.
CREATE FUNCTION app.order_places(p_order uuid)
  RETURNS TABLE (seat smallint, registration_id uuid, status text,
    attendee_name text, attendee_email text, refund_id uuid)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public
  AS $$
    WITH RECURSIVE base AS (
      SELECT r.id, coalesce(r.booking_seat, 1)::smallint AS seat
      FROM public.orders o
      JOIN public.registrations r ON r.event_id = o.event_id
       AND (r.id = o.registration_id OR r.id = o.offer_registration_id
            OR r.booking_id = o.id)
      WHERE o.id = p_order AND o.status = 'paid'
    ), chain AS (
      SELECT id, seat FROM base
      UNION
      SELECT n.id, c.seat FROM chain c
      JOIN public.registrations n ON n.transferred_from_id = c.id
    )
    SELECT DISTINCT ON (c.seat) c.seat, r.id, r.status, r.attendee_name,
           r.attendee_email, p.refund_id
    FROM chain c
    JOIN public.registrations r ON r.id = c.id
    LEFT JOIN public.refund_places p ON p.order_id = p_order AND p.seat = c.seat
    ORDER BY c.seat, (r.status <> 'cancelled') DESC, r.created_at DESC
  $$;
REVOKE ALL ON FUNCTION app.order_places(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.order_places(uuid) TO app_user;

-- k of q places' part of an amount x for a whole order, when `done` places
-- were refunded before: every place's parts add up to x.
CREATE FUNCTION app.share_of(x bigint, done integer, k integer, q integer)
  RETURNS bigint
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog
  AS $$ SELECT x * (done + k) / q - x * done / q $$;
REVOKE ALL ON FUNCTION app.share_of(bigint, integer, integer, integer) FROM PUBLIC;

-- What the event still holds for its organizer: earnings less refunds, less
-- what was paid out or is asked for. Refunds may not take it below zero.
CREATE FUNCTION app.event_balance(target uuid) RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT coalesce((SELECT sum(organizer_share_minor - refunded_organizer_minor)
                     FROM public.orders
                     WHERE event_id = target AND status = 'paid'), 0)
         - coalesce((SELECT sum(amount_minor) FROM public.withdrawals
                     WHERE event_id = target
                       AND status IN ('paid', 'requested')), 0)
  $$;
REVOKE ALL ON FUNCTION app.event_balance(uuid) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- Asking for a refund
-- ---------------------------------------------------------------------------

-- The one way a refund is made. Not callable by any role: the wrappers
-- below say who may, and why.
CREATE FUNCTION app.make_refund(p_order uuid, p_key text, p_seats smallint[],
  p_kind text, p_reason text)
  RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  o public.orders%ROWTYPE;
  existing public.refunds%ROWTYPE;
  ev uuid;
  seats smallint[];
  k integer;
  q integer;
  done integer;
  share_k bigint;
  gateway_k bigint;
  platform_k bigint;
  amount bigint;
  organizer bigint;
  new_id uuid;
BEGIN
  IF p_key IS NULL OR p_key !~ '^[A-Za-z0-9_-]{16,80}$' THEN
    RAISE EXCEPTION 'refund: bad key' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO existing FROM public.refunds WHERE idempotency_key = p_key;
  IF FOUND THEN
    IF existing.order_id IS DISTINCT FROM p_order THEN
      RAISE EXCEPTION 'refund: bad key' USING ERRCODE = 'P0001';
    END IF;
    RETURN existing.id;
  END IF;

  -- The event first, then the order, as checkout and settling do; FOR
  -- UPDATE so refunds and withdrawal requests weigh the balance one at a time.
  SELECT o2.event_id INTO ev FROM public.orders o2 WHERE o2.id = p_order;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'refund: no order' USING ERRCODE = 'P0001';
  END IF;
  PERFORM 1 FROM public.events e WHERE e.id = ev FOR UPDATE;
  SELECT * INTO o FROM public.orders o2 WHERE o2.id = p_order FOR UPDATE;

  IF o.status NOT IN ('paid', 'paid_no_place') THEN
    RAISE EXCEPTION 'refund: not paid' USING ERRCODE = 'P0001';
  END IF;
  IF (p_reason = 'no_place') <> (o.status = 'paid_no_place') THEN
    RAISE EXCEPTION 'refund: not allowed' USING ERRCODE = 'P0001';
  END IF;
  IF o.paid_at < now() - interval '6 months' THEN
    RAISE EXCEPTION 'refund: too old' USING ERRCODE = 'P0001';
  END IF;
  IF p_kind NOT IN ('full', 'price')
     OR (p_kind = 'price' AND (o.fee_paid_by <> 'guest' OR p_reason <> 'organizer')) THEN
    RAISE EXCEPTION 'refund: bad kind' USING ERRCODE = 'P0001';
  END IF;

  q := o.quantity;
  done := o.refunded_places;
  IF o.status = 'paid_no_place' OR p_reason = 'event_cancelled' THEN
    -- Everything not yet refunded.
    seats := ARRAY(SELECT s::smallint FROM generate_series(1, q) s
                   WHERE NOT EXISTS (SELECT 1 FROM public.refund_places p
                                     WHERE p.order_id = o.id AND p.seat = s));
  ELSE
    seats := ARRAY(SELECT DISTINCT s FROM unnest(p_seats) s ORDER BY s);
  END IF;
  k := coalesce(cardinality(seats), 0);
  IF k = 0 THEN
    RAISE EXCEPTION 'refund: nothing' USING ERRCODE = 'P0001';
  END IF;
  IF k <> coalesce(cardinality(p_seats), k)
     OR EXISTS (SELECT 1 FROM unnest(seats) s WHERE s < 1 OR s > q)
     OR EXISTS (SELECT 1 FROM public.refund_places p
                WHERE p.order_id = o.id AND p.seat = ANY (seats)) THEN
    RAISE EXCEPTION 'refund: bad places' USING ERRCODE = 'P0001';
  END IF;
  -- A team is refunded whole: one member leaving could break its size.
  IF o.team IS NOT NULL AND k <> q - done THEN
    RAISE EXCEPTION 'refund: whole team' USING ERRCODE = 'P0001';
  END IF;

  share_k := app.share_of(o.organizer_share_minor, done, k, q);
  gateway_k := app.share_of(o.gateway_fee_minor, done, k, q);
  platform_k := app.share_of(o.platform_fee_minor, done, k, q);
  IF o.fee_paid_by = 'guest' THEN
    -- Paid price + fees; the share is the price.
    IF p_kind = 'price' THEN
      amount := share_k;
      organizer := share_k;
    ELSE
      amount := share_k + gateway_k + platform_k;
      organizer := share_k + gateway_k;
    END IF;
  ELSE
    -- Paid the price; the organizer's share is what the fees left.
    amount := app.share_of(o.total_minor, done, k, q);
    organizer := amount - platform_k;
  END IF;
  IF p_reason = 'no_place' THEN
    -- Never the organizer's: their payable is reversed, MakeMyEvent bears
    -- the rest, the gateway fee Cashfree keeps included.
    organizer := o.organizer_share_minor;
  ELSIF app.event_balance(o.event_id) < organizer THEN
    RAISE EXCEPTION 'refund: balance' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.refunds (order_id, event_id, idempotency_key, reason,
    kind, places, amount_minor, organizer_minor, currency, requested_by)
  VALUES (o.id, o.event_id, p_key, p_reason, p_kind, k, amount, organizer,
    o.currency, CASE WHEN p_reason = 'organizer' THEN app.current_user_id() END)
  RETURNING id INTO new_id;

  IF o.status = 'paid' THEN
    INSERT INTO public.refund_places (order_id, seat, refund_id, registration_id)
    SELECT o.id, s, new_id,
           (SELECT pl.registration_id FROM app.order_places(o.id) pl
            WHERE pl.seat = s)
    FROM unnest(seats) s;
    UPDATE public.registrations r SET status = 'cancelled', updated_at = now()
     WHERE r.id IN (SELECT p.registration_id FROM public.refund_places p
                    WHERE p.refund_id = new_id)
       AND r.status <> 'cancelled';
  ELSE
    INSERT INTO public.refund_places (order_id, seat, refund_id)
    SELECT o.id, s, new_id FROM unnest(seats) s;
  END IF;

  UPDATE public.orders
     SET refunded_minor = refunded_minor + amount,
         refunded_organizer_minor = refunded_organizer_minor + organizer,
         refunded_places = refunded_places + k,
         updated_at = now()
   WHERE id = o.id;

  INSERT INTO public.ledger_entries (order_id, event_id, account, amount_minor, currency)
  SELECT o.id, o.event_id, a, m, o.currency
  FROM (VALUES ('organizer_payable', organizer),
               ('platform_fee', amount - organizer),
               ('refund_payable', -amount)) AS l(a, m)
  WHERE m <> 0;

  INSERT INTO public.audit_log (event_id, action, target_id, details)
  VALUES (o.event_id, 'refund.request', new_id::text,
    jsonb_build_object('order', o.id, 'reason', p_reason, 'kind', p_kind,
      'places', k, 'seats', to_jsonb(seats), 'amount_minor', amount,
      'organizer_minor', organizer, 'currency', o.currency));
  RETURN new_id;
END
$$;
REVOKE ALL ON FUNCTION app.make_refund(uuid, text, smallint[], text, text) FROM PUBLIC;

-- From the event's Finance page: those with its finance access, with the
-- second sign-in step (a private draft's owner too: it sold nothing).
CREATE FUNCTION app.request_refund(p_order uuid, p_key text, p_seats smallint[],
  p_kind text)
  RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  ev uuid;
BEGIN
  SELECT event_id INTO ev FROM public.orders WHERE id = p_order;
  IF ev IS NULL OR NOT app.has_two_step() OR NOT app.finance_access(ev) THEN
    RAISE EXCEPTION 'refund: not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN app.make_refund(p_order, p_key, p_seats, p_kind, 'organizer');
END
$$;
REVOKE ALL ON FUNCTION app.request_refund(uuid, text, smallint[], text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.request_refund(uuid, text, smallint[], text) TO app_user;

-- Asks again after Cashfree refused: a new attempt, sent with a new
-- Cashfree refund id. The same people as asking.
CREATE FUNCTION app.retry_refund(p_refund uuid) RETURNS smallint
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  r public.refunds%ROWTYPE;
BEGIN
  SELECT * INTO r FROM public.refunds WHERE id = p_refund FOR UPDATE;
  IF NOT FOUND OR NOT app.has_two_step() OR NOT app.finance_access(r.event_id) THEN
    RAISE EXCEPTION 'refund: not allowed' USING ERRCODE = '42501';
  END IF;
  IF r.status <> 'failed' THEN
    RAISE EXCEPTION 'refund: not failed' USING ERRCODE = 'P0001';
  END IF;
  IF r.attempt >= 99 THEN
    RAISE EXCEPTION 'refund: too many' USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.refunds
     SET status = 'pending', attempt = attempt + 1, cf_status = NULL,
         cf_refund_id = NULL, status_note = NULL, sent_at = NULL,
         decided_at = NULL, updated_at = now()
   WHERE id = r.id;
  INSERT INTO public.audit_log (event_id, action, target_id, details)
  VALUES (r.event_id, 'refund.retry', r.id::text,
    jsonb_build_object('attempt', r.attempt + 1));
  RETURN r.attempt + 1;
END
$$;
REVOKE ALL ON FUNCTION app.retry_refund(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.retry_refund(uuid) TO app_user;

-- The automatic refunds, for the sweep and the moment an event is cancelled
-- or an order settles with no place: every paid-with-no-place order, and
-- every paid order of a cancelled event, not yet wholly refunded. A refund
-- the organizer's balance can't cover is left (and counted): the Finance
-- page shows it, and the next sweep tries again.
CREATE FUNCTION app.queue_auto_refunds(n integer)
  RETURNS TABLE (created integer, skipped integer)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  row record;
  made integer := 0;
  left_over integer := 0;
BEGIN
  FOR row IN
    SELECT o.id, o.status, o.refunded_places
    FROM public.orders o
    LEFT JOIN public.events e ON e.id = o.event_id
    WHERE o.refunded_places < o.quantity
      AND o.paid_at >= now() - interval '6 months'
      AND (o.status = 'paid_no_place'
           OR (o.status = 'paid' AND e.status = 'cancelled'))
    ORDER BY o.paid_at
    LIMIT greatest(1, least(n, 200))
  LOOP
    BEGIN
      PERFORM app.make_refund(row.id,
        format('auto-%s-%s', row.id, row.refunded_places), NULL, 'full',
        CASE WHEN row.status = 'paid_no_place' THEN 'no_place'
             ELSE 'event_cancelled' END);
      made := made + 1;
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM NOT LIKE 'refund: %' THEN RAISE; END IF;
      left_over := left_over + 1;
    END;
  END LOOP;
  RETURN QUERY SELECT made, left_over;
END
$$;
REVOKE ALL ON FUNCTION app.queue_auto_refunds(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.queue_auto_refunds(integer) TO app_payments;

-- ---------------------------------------------------------------------------
-- Cashfree's answers
-- ---------------------------------------------------------------------------

-- Refunds to send or ask about: never sent (oldest first), or sent and
-- still waiting on Cashfree for more than `age`.
CREATE FUNCTION app.refunds_due(n integer, age interval)
  RETURNS TABLE (refund_id uuid, order_id uuid, attempt smallint,
    amount_minor bigint, currency text, sent boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT r.id, r.order_id, r.attempt, r.amount_minor, r.currency,
           r.sent_at IS NOT NULL
    FROM public.refunds r
    WHERE r.status = 'pending'
      AND (r.sent_at IS NULL OR r.updated_at < now() - age)
    ORDER BY r.updated_at
    LIMIT greatest(1, least(n, 500))
  $$;
REVOKE ALL ON FUNCTION app.refunds_due(integer, interval) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.refunds_due(integer, interval) TO app_payments;

-- One refund, to send: what Cashfree is asked for.
CREATE FUNCTION app.refund_to_send(p_refund uuid)
  RETURNS TABLE (order_id uuid, attempt smallint, amount_minor bigint,
    currency text, status text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT r.order_id, r.attempt, r.amount_minor, r.currency, r.status
    FROM public.refunds r WHERE r.id = p_refund
  $$;
REVOKE ALL ON FUNCTION app.refund_to_send(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.refund_to_send(uuid) TO app_payments;

-- The one way a refund ends, from Cashfree's own record of that attempt
-- (Create Refund's answer or Get Refund): SUCCESS for exactly the amount
-- and currency asked succeeds it and books the money leaving; CANCELLED or
-- REJECTED from Cashfree, or REFUSED (Cashfree turned the request down),
-- fails it; anything else keeps it pending with Cashfree's word noted. An
-- older attempt's answer changes nothing. Safe to run any number of times.
CREATE FUNCTION app.settle_refund(p_refund uuid, p_attempt smallint,
  p_status text, p_cf_refund_id text, p_amount bigint, p_currency text,
  p_note text)
  RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  r public.refunds%ROWTYPE;
BEGIN
  IF p_status IS NULL OR p_status !~ '^[A-Z_]{1,40}$' THEN
    RAISE EXCEPTION 'refund: bad status' USING ERRCODE = 'P0001';
  END IF;
  IF p_cf_refund_id IS NOT NULL AND p_cf_refund_id !~ '^[0-9A-Za-z_-]{1,64}$' THEN
    RAISE EXCEPTION 'refund: bad id' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO r FROM public.refunds WHERE id = p_refund FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'refund: unknown' USING ERRCODE = 'P0001';
  END IF;
  IF p_attempt IS DISTINCT FROM r.attempt THEN
    RETURN 'stale';
  END IF;
  IF r.status <> 'pending' THEN
    RETURN 'already';
  END IF;

  IF p_status = 'SUCCESS' THEN
    IF p_amount IS DISTINCT FROM r.amount_minor
       OR p_currency IS DISTINCT FROM r.currency THEN
      RAISE EXCEPTION 'refund: amount' USING ERRCODE = 'P0001';
    END IF;
    UPDATE public.refunds
       SET status = 'succeeded', cf_status = p_status,
           cf_refund_id = coalesce(p_cf_refund_id, cf_refund_id),
           status_note = left(p_note, 200),
           sent_at = coalesce(sent_at, now()), decided_at = now(),
           updated_at = now()
     WHERE id = r.id;
    INSERT INTO public.ledger_entries (order_id, event_id, account, amount_minor, currency)
    VALUES (r.order_id, r.event_id, 'refund_payable', r.amount_minor, r.currency),
           (r.order_id, r.event_id, 'cashfree_receivable', -r.amount_minor, r.currency);
    INSERT INTO public.audit_log (event_id, action, target_id, details)
    VALUES (r.event_id, 'refund.succeeded', r.id::text,
      jsonb_build_object('attempt', r.attempt, 'cf_refund_id', p_cf_refund_id,
        'amount_minor', r.amount_minor));
    RETURN 'succeeded';
  END IF;

  IF p_status IN ('CANCELLED', 'REJECTED', 'REFUSED') THEN
    UPDATE public.refunds
       SET status = 'failed', cf_status = p_status,
           cf_refund_id = coalesce(p_cf_refund_id, cf_refund_id),
           status_note = left(p_note, 200), decided_at = now(),
           updated_at = now()
     WHERE id = r.id;
    INSERT INTO public.audit_log (event_id, action, target_id, details)
    VALUES (r.event_id, 'refund.failed', r.id::text,
      jsonb_build_object('attempt', r.attempt, 'status', p_status));
    RETURN 'failed';
  END IF;

  UPDATE public.refunds
     SET cf_status = p_status,
         cf_refund_id = coalesce(p_cf_refund_id, cf_refund_id),
         status_note = left(p_note, 200),
         sent_at = coalesce(sent_at, now()), updated_at = now()
   WHERE id = r.id;
  RETURN 'pending';
END
$$;
REVOKE ALL ON FUNCTION app.settle_refund(uuid, smallint, text, text, bigint,
  text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.settle_refund(uuid, smallint, text, text, bigint,
  text, text) TO app_payments;

-- ---------------------------------------------------------------------------
-- Balances net of refunds
-- ---------------------------------------------------------------------------

-- Settled earnings less refunds, less what was paid out; never more than
-- the whole balance (a refund of an order Cashfree hasn't settled yet
-- comes out of what's processing first).
CREATE OR REPLACE FUNCTION app.withdrawable(target uuid) RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT least(
             coalesce(sum(organizer_share_minor - refunded_organizer_minor)
               FILTER (WHERE settled_at IS NOT NULL), 0),
             coalesce(sum(organizer_share_minor - refunded_organizer_minor), 0))
         - coalesce((SELECT sum(amount_minor) FROM public.withdrawals
                     WHERE event_id = target AND status = 'paid'), 0)
    FROM public.orders
    WHERE event_id = target AND status = 'paid'
  $$;

DROP FUNCTION app.org_finance(uuid);
CREATE FUNCTION app.org_finance(org uuid)
  RETURNS TABLE (event_id uuid, title text, slug text, status text,
    starts_at timestamptz, ends_at timestamptz, sales bigint, share bigint,
    settled bigint, paid_out bigint, requested bigint, opens_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
#variable_conflict use_column
DECLARE
  wait interval;
BEGIN
  IF org IS NULL OR NOT app.manages_payouts(org, NULL) THEN
    RAISE EXCEPTION 'withdraw: not allowed' USING ERRCODE = '42501';
  END IF;
  -- The organization's first payout waits longer (app.withdrawal_opens_at).
  wait := CASE WHEN EXISTS (
      SELECT 1 FROM public.withdrawals w
      JOIN public.events x ON x.id = w.event_id
      WHERE x.organization_id = org AND w.status = 'paid')
    THEN interval '24 hours' ELSE interval '72 hours' END;
  RETURN QUERY
    WITH ev AS (
      SELECT e.id, e.title, e.slug, e.status, e.starts_at, e.ends_at
      FROM public.events e WHERE e.organization_id = org
    ), sold AS (
      SELECT o.event_id,
             sum(o.price_minor * o.quantity)::bigint AS sales,
             sum(o.organizer_share_minor - o.refunded_organizer_minor)::bigint AS share,
             coalesce(sum(o.organizer_share_minor - o.refunded_organizer_minor)
               FILTER (WHERE o.settled_at IS NOT NULL), 0)::bigint AS settled
      FROM public.orders o
      WHERE o.event_id IN (SELECT id FROM ev) AND o.status = 'paid'
      GROUP BY o.event_id
    ), withdrawn AS (
      SELECT w.event_id,
             coalesce(sum(w.amount_minor) FILTER (WHERE w.status = 'paid'), 0)::bigint AS paid,
             coalesce(sum(w.amount_minor) FILTER (WHERE w.status = 'requested'), 0)::bigint AS open
      FROM public.withdrawals w
      WHERE w.event_id IN (SELECT id FROM ev)
      GROUP BY w.event_id
    )
    SELECT ev.id, ev.title, ev.slug, ev.status, ev.starts_at, ev.ends_at,
           coalesce(sold.sales, 0), coalesce(sold.share, 0),
           least(coalesce(sold.settled, 0), coalesce(sold.share, 0)),
           coalesce(withdrawn.paid, 0), coalesce(withdrawn.open, 0),
           coalesce(ev.ends_at, ev.starts_at) + wait
    FROM ev
    LEFT JOIN sold ON sold.event_id = ev.id
    LEFT JOIN withdrawn ON withdrawn.event_id = ev.id
    WHERE sold.event_id IS NOT NULL OR withdrawn.event_id IS NOT NULL;
END
$$;
REVOKE ALL ON FUNCTION app.org_finance(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.org_finance(uuid) TO app_user;
