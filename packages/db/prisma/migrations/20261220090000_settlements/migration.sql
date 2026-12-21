-- ---------------------------------------------------------------------------
-- Settlements: when Cashfree has really paid an order's money out to us
--
-- A paid order's money first sits with Cashfree, which pays it out to
-- MakeMyEvent's bank a day or more later, less its own charges (Cashfree:
-- Get Settlements by Order ID, which also answers pending and failed
-- settlements). Until then the organizer's share of it is "processing"; once
-- Cashfree's record says that payment's settlement succeeded it is
-- "available", and only available money can be withdrawn. That is how
-- MakeMyPass's Finance shows it (Processing, then Available to withdraw),
-- driven here by Cashfree's own record rather than a timer.
--
-- A scheduled job (app/api/payments/settlements) asks Cashfree about paid
-- orders not yet settled, oldest first, and records each settlement once,
-- as the payments role, which reads no table:
--   app.unsettled_orders(n)   the orders to ask about
--   app.record_settlement()   Cashfree's settlement id and UTR, what reached
--                             our bank and what Cashfree kept; writes the
--                             ledger: the receivable leaves Cashfree, the
--                             bank receives the rest, Cashfree's charges are
--                             booked as what they really were.
--
-- Orders paid with no place (paid_no_place) are settled too: that money
-- reaches our bank and is owed back to the guest, never to the organizer.
-- ---------------------------------------------------------------------------

ALTER TABLE "orders"
  ADD COLUMN "settled_at" timestamptz,
  ADD COLUMN "cf_settlement_id" text,
  ADD COLUMN "settlement_utr" text,
  ADD COLUMN "settled_minor" bigint,
  ADD COLUMN "cashfree_charges_minor" bigint;

ALTER TABLE "orders"
  ADD CONSTRAINT "orders_settlement_check" CHECK (
    (settled_at IS NULL AND cf_settlement_id IS NULL AND settled_minor IS NULL
      AND cashfree_charges_minor IS NULL)
    OR (settled_at IS NOT NULL AND cf_settlement_id IS NOT NULL
      AND status IN ('paid', 'paid_no_place')
      AND settled_minor >= 0 AND cashfree_charges_minor >= 0
      AND settled_minor + cashfree_charges_minor = total_minor)),
  ADD CONSTRAINT "orders_settlement_utr_check" CHECK (
    settlement_utr IS NULL OR length(settlement_utr) <= 64),
  ADD CONSTRAINT "orders_cf_settlement_id_check" CHECK (
    cf_settlement_id IS NULL OR length(cf_settlement_id) <= 64);

-- Two ledger accounts: the bank Cashfree pays into, and what it kept.
ALTER TABLE "ledger_entries"
  DROP CONSTRAINT "ledger_entries_account",
  ADD CONSTRAINT "ledger_entries_account" CHECK (account IN (
    'cashfree_receivable', 'gateway_fee', 'platform_fee', 'organizer_payable',
    'payout_sent', 'bank', 'cashfree_charges'));

-- The job's question, oldest paid first: only the orders still waiting.
CREATE INDEX "orders_unsettled_idx" ON "orders" ("paid_at")
  WHERE settled_at IS NULL AND status IN ('paid', 'paid_no_place');

-- Paid orders Cashfree hasn't settled yet, oldest first, paid at least
-- `age` ago (Cashfree never settles the same day).
CREATE FUNCTION app.unsettled_orders(n integer, age interval)
  RETURNS TABLE (order_id uuid, paid_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT o.id, o.paid_at FROM public.orders o
     WHERE o.settled_at IS NULL AND o.status IN ('paid', 'paid_no_place')
       AND o.paid_at <= now() - age
     ORDER BY o.paid_at, o.id
     LIMIT least(greatest(n, 1), 500)
  $$;

-- Records Cashfree's settlement of one order, once: 'settled' now,
-- 'already' when it was before (the same settlement), or raises
-- "settlement: <reason>". p_payment and p_currency are the payment Cashfree
-- settled, which must be this order's total; p_amount is what reached our
-- bank, and the rest of the total is what Cashfree kept.
CREATE FUNCTION app.record_settlement(
  p_order uuid, p_settlement text, p_utr text, p_payment bigint,
  p_currency text, p_amount bigint, p_at timestamptz)
  RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  o public.orders;
BEGIN
  IF p_settlement IS NULL OR p_settlement !~ '^[0-9A-Za-z_-]{1,64}$' THEN
    RAISE EXCEPTION 'settlement: bad id' USING ERRCODE = '22023';
  END IF;
  IF p_utr IS NOT NULL AND p_utr !~ '^[0-9A-Za-z_-]{1,64}$' THEN
    RAISE EXCEPTION 'settlement: bad utr' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO o FROM public.orders WHERE id = p_order FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'settlement: no order' USING ERRCODE = 'P0001';
  END IF;
  IF o.settled_at IS NOT NULL THEN
    IF o.cf_settlement_id = p_settlement THEN
      RETURN 'already';
    END IF;
    RAISE EXCEPTION 'settlement: settled differently' USING ERRCODE = 'P0001';
  END IF;
  IF o.status NOT IN ('paid', 'paid_no_place') THEN
    RAISE EXCEPTION 'settlement: not paid' USING ERRCODE = 'P0001';
  END IF;
  IF p_payment IS DISTINCT FROM o.total_minor
     OR p_currency IS DISTINCT FROM o.currency THEN
    RAISE EXCEPTION 'settlement: payment' USING ERRCODE = 'P0001';
  END IF;
  IF p_amount IS NULL OR p_amount < 0 OR p_amount > o.total_minor THEN
    RAISE EXCEPTION 'settlement: amount' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.orders
     SET settled_at = coalesce(p_at, now()),
         cf_settlement_id = p_settlement,
         settlement_utr = p_utr,
         settled_minor = p_amount,
         cashfree_charges_minor = o.total_minor - p_amount,
         updated_at = now()
   WHERE id = o.id;

  INSERT INTO public.ledger_entries (order_id, event_id, account, amount_minor, currency)
  VALUES
    (o.id, o.event_id, 'cashfree_receivable', -o.total_minor, o.currency),
    (o.id, o.event_id, 'bank', p_amount, o.currency),
    (o.id, o.event_id, 'cashfree_charges', o.total_minor - p_amount, o.currency);

  INSERT INTO public.audit_log (event_id, action, target_id, details)
  VALUES (o.event_id, 'order.settled', o.id::text,
    jsonb_build_object('cf_settlement_id', p_settlement, 'utr', p_utr,
      'settled_minor', p_amount, 'charges_minor', o.total_minor - p_amount,
      'currency', o.currency));
  RETURN 'settled';
END
$$;

REVOKE ALL ON FUNCTION app.unsettled_orders(integer, interval),
  app.record_settlement(uuid, text, text, bigint, text, bigint, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.unsettled_orders(integer, interval),
  app.record_settlement(uuid, text, text, bigint, text, bigint, timestamptz) TO app_payments;

-- What can be withdrawn: the shares of paid orders Cashfree has settled,
-- less paid withdrawals. Money still processing waits.
CREATE OR REPLACE FUNCTION app.withdrawable(target uuid) RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT coalesce((SELECT sum(organizer_share_minor) FROM public.orders
                     WHERE event_id = target AND status = 'paid'
                       AND settled_at IS NOT NULL), 0)
         - coalesce((SELECT sum(amount_minor) FROM public.withdrawals
                     WHERE event_id = target AND status = 'paid'), 0)
  $$;

-- The organization's Finance page, now with each event's settled share.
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
             sum(o.organizer_share_minor)::bigint AS share,
             coalesce(sum(o.organizer_share_minor)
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
           coalesce(sold.settled, 0),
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
