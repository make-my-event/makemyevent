-- ---------------------------------------------------------------------------
-- Coupons: discount codes on an event's paid tickets
--
-- The organizer makes a code (EARLY20) worth a percentage or a fixed amount
-- off each place, on all paid tickets or chosen ones, with an optional most
-- places, start and end. Guests type it on the event page, or open a link
-- with ?code=EARLY20.
--
-- The discount is worked out here, never in the browser: app.begin_checkout
-- takes the code, checks it under the event's lock that checkout already
-- holds, and stores on the order what the place cost before (list_price),
-- what it costs now (price_minor) and the code. Everything after that
-- (Cashfree's amount, the fee, settling, refunds, the ledger) reads
-- price_minor as before, so the fee is on the discounted price and a
-- discount costs the organizer only their own share.
--
-- A use is a place: a group of three uses three. app.coupon_uses() counts
-- the places of paid orders not refunded and of unpaid orders still held,
-- so an unpaid checkout or a refund gives its places back.
--
-- A price left between ₹0 and ₹10 (the lowest a paid ticket may cost) is
-- charged ₹10: the fixed ₹3 fee would otherwise be most of it, or more than
-- the organizer's share. The dashboard refuses such codes when they're
-- saved; this only catches a ticket's price changed later.
--
-- A code that takes a place to ₹0 confirms it at once, with no payment: an
-- order is kept at ₹0, paid, with nothing for Cashfree and no ledger lines.
-- Nothing on it can be refunded, so its places stay counted as uses.
--
-- A code can't be renamed once an order has used it, nor deleted (the
-- orders keep pointing at it): it is switched off instead.
-- ---------------------------------------------------------------------------

CREATE TABLE "coupons" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "event_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "value" BIGINT NOT NULL,
    "all_tickets" BOOLEAN NOT NULL DEFAULT true,
    "max_uses" INTEGER,
    "starts_at" TIMESTAMPTZ,
    "ends_at" TIMESTAMPTZ,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_id" UUID,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by_id" UUID,

    CONSTRAINT "coupons_pkey" PRIMARY KEY ("id"),
    -- Stored upper-case: typed codes are matched without case.
    CONSTRAINT "coupons_code_format" CHECK (code ~ '^[A-Z0-9_-]{3,30}$'),
    CONSTRAINT "coupons_kind" CHECK (kind IN ('percent', 'amount')),
    -- A percentage 1–100; an amount in paise, up to the dearest ticket.
    CONSTRAINT "coupons_value" CHECK (
      CASE kind WHEN 'percent' THEN value BETWEEN 1 AND 100
                ELSE value BETWEEN 1 AND 100000000 END),
    CONSTRAINT "coupons_max_uses" CHECK (max_uses IS NULL OR max_uses BETWEEN 1 AND 1000000),
    CONSTRAINT "coupons_dates" CHECK (
      starts_at IS NULL OR ends_at IS NULL OR ends_at > starts_at)
);

CREATE UNIQUE INDEX "coupons_event_id_code_key" ON "coupons"("event_id", "code");
CREATE UNIQUE INDEX "coupons_id_event_id_key" ON "coupons"("id", "event_id");
CREATE INDEX "coupons_created_by_id_idx" ON "coupons"("created_by_id");
CREATE INDEX "coupons_updated_by_id_idx" ON "coupons"("updated_by_id");

ALTER TABLE "coupons" ADD CONSTRAINT "coupons_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- The tickets a code is for, when it isn't for all of them.
CREATE TABLE "coupon_tickets" (
    "coupon_id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "ticket_type_id" UUID NOT NULL,

    CONSTRAINT "coupon_tickets_pkey" PRIMARY KEY ("coupon_id", "ticket_type_id")
);

CREATE INDEX "coupon_tickets_ticket_type_id_event_id_idx" ON "coupon_tickets"("ticket_type_id", "event_id");
CREATE INDEX "coupon_tickets_coupon_id_event_id_idx" ON "coupon_tickets"("coupon_id", "event_id");

ALTER TABLE "coupon_tickets" ADD CONSTRAINT "coupon_tickets_coupon_id_event_id_fkey" FOREIGN KEY ("coupon_id", "event_id") REFERENCES "coupons"("id", "event_id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "coupon_tickets" ADD CONSTRAINT "coupon_tickets_ticket_type_id_event_id_fkey" FOREIGN KEY ("ticket_type_id", "event_id") REFERENCES "ticket_types"("id", "event_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- What an order's code took off.
ALTER TABLE "orders"
  ADD COLUMN "coupon_id" uuid,
  ADD COLUMN "coupon_code" text,
  ADD COLUMN "list_price_minor" bigint,
  ADD CONSTRAINT "orders_coupon_shape" CHECK (
    (coupon_id IS NULL AND coupon_code IS NULL AND list_price_minor IS NULL)
    OR (coupon_id IS NOT NULL AND coupon_code IS NOT NULL
        AND list_price_minor >= price_minor));

-- A ₹0 order is one a code took whole: no fee, no share, no payment.
-- Otherwise as 20261206090000_group_booking and 20261201090000_paid_checkout.
ALTER TABLE "orders"
  DROP CONSTRAINT "orders_amounts",
  ADD CONSTRAINT "orders_amounts" CHECK (
    ((price_minor BETWEEN 1000 AND 100000000 AND organizer_share_minor > 0)
     OR (price_minor = 0 AND coupon_id IS NOT NULL AND gateway_fee_minor = 0
         AND platform_fee_minor = 0 AND organizer_share_minor = 0))
    AND gateway_fee_minor >= 0 AND platform_fee_minor >= 0
    AND total_minor = gateway_fee_minor + platform_fee_minor + organizer_share_minor
    AND CASE fee_paid_by
      WHEN 'guest' THEN organizer_share_minor = price_minor * quantity
      ELSE total_minor = price_minor * quantity
    END),
  DROP CONSTRAINT "orders_paid_at",
  ADD CONSTRAINT "orders_paid_at" CHECK (
    (status IN ('paid', 'paid_no_place')) = (paid_at IS NOT NULL
      AND (cf_payment_id IS NOT NULL OR total_minor = 0))),
  ADD CONSTRAINT "orders_free_no_payment" CHECK (
    total_minor > 0 OR (cf_payment_id IS NULL AND payment_session_id IS NULL));

ALTER TABLE "orders" ADD CONSTRAINT "orders_coupon_id_fkey" FOREIGN KEY ("coupon_id") REFERENCES "coupons"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
CREATE INDEX "orders_coupon_id_idx" ON "orders"("coupon_id") WHERE coupon_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Stamps and the rename guard
-- ---------------------------------------------------------------------------

-- Who made it and who changed it last, from the database; a used code
-- keeps its name, since orders and receipts show it.
CREATE FUNCTION app.stamp_coupon() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.created_at := now();
    NEW.created_by_id := app.current_user_id();
  ELSE
    IF NEW.event_id <> OLD.event_id THEN
      RAISE EXCEPTION 'coupon: event' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.code <> OLD.code AND EXISTS (
      SELECT 1 FROM public.orders o WHERE o.coupon_id = OLD.id
    ) THEN
      RAISE EXCEPTION 'coupon: used' USING ERRCODE = 'P0001';
    END IF;
    NEW.created_at := OLD.created_at;
    NEW.created_by_id := OLD.created_by_id;
  END IF;
  NEW.updated_at := now();
  NEW.updated_by_id := app.current_user_id();
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.stamp_coupon() FROM PUBLIC;

CREATE TRIGGER coupons_stamp
  BEFORE INSERT OR UPDATE ON "coupons"
  FOR EACH ROW EXECUTE FUNCTION app.stamp_coupon();

-- ---------------------------------------------------------------------------
-- Who may do what
--
-- Coupons are the organizer's (Tickets, sections.ts): those who manage the
-- event read and change them; volunteers don't see them. Guests never read
-- the tables: the event page asks app.coupon_preview() about one code.
-- ---------------------------------------------------------------------------

ALTER TABLE "coupons" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "coupon_tickets" ENABLE ROW LEVEL SECURITY;

GRANT SELECT, DELETE ON "coupons" TO app_user;
GRANT INSERT (id, event_id, code, kind, value, all_tickets, max_uses,
              starts_at, ends_at, active, created_at, updated_at)
  ON "coupons" TO app_user;
GRANT UPDATE (code, kind, value, all_tickets, max_uses, starts_at, ends_at,
              active, updated_at)
  ON "coupons" TO app_user;

CREATE POLICY coupons_select ON "coupons" FOR SELECT TO app_user
  USING (app.manages_event(event_id));
CREATE POLICY coupons_insert ON "coupons" FOR INSERT TO app_user
  WITH CHECK (app.manages_event(event_id));
CREATE POLICY coupons_update ON "coupons" FOR UPDATE TO app_user
  USING (app.manages_event(event_id))
  WITH CHECK (app.manages_event(event_id));
CREATE POLICY coupons_delete ON "coupons" FOR DELETE TO app_user
  USING (app.manages_event(event_id));

GRANT SELECT, DELETE, INSERT (coupon_id, event_id, ticket_type_id)
  ON "coupon_tickets" TO app_user;

CREATE POLICY coupon_tickets_select ON "coupon_tickets" FOR SELECT TO app_user
  USING (app.manages_event(event_id));
CREATE POLICY coupon_tickets_insert ON "coupon_tickets" FOR INSERT TO app_user
  WITH CHECK (app.manages_event(event_id));
CREATE POLICY coupon_tickets_delete ON "coupon_tickets" FOR DELETE TO app_user
  USING (app.manages_event(event_id));

-- Supabase's API roles get nothing, as with every other table.
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.coupons FROM %I', r);
      EXECUTE format('REVOKE ALL ON TABLE public.coupon_tickets FROM %I', r);
    END IF;
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------
-- Working a code out
-- ---------------------------------------------------------------------------

-- One place's price after a code. A percentage is rounded down to the paisa
-- (₹333.33 at 10% is ₹33.33 off); an amount never takes it below ₹0; a price
-- left between ₹0 and ₹10 is charged ₹10. packages/core's couponPrice is
-- the same; a test checks the two agree.
CREATE FUNCTION app.coupon_price(price bigint, kind text, value bigint)
  RETURNS bigint
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog
  AS $$
    SELECT CASE WHEN left_over > 0 AND left_over < 1000 THEN least(price, 1000)
                ELSE left_over END
      FROM (SELECT price - CASE kind WHEN 'percent' THEN price * value / 100
                                     ELSE least(value, price) END AS left_over) d
  $$;
REVOKE ALL ON FUNCTION app.coupon_price(bigint, text, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.coupon_price(bigint, text, bigint) TO app_user;

-- The places a code is holding now: paid and not refunded, or held for a
-- payment under way. One order may be left out: the guest's own, while
-- checkout decides whether to resume it.
CREATE FUNCTION app.coupon_uses(p_coupon uuid, p_except uuid DEFAULT NULL)
  RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT coalesce(sum(CASE WHEN o.status = 'paid'
                             THEN o.quantity - o.refunded_places
                             ELSE o.quantity END), 0)::bigint
      FROM public.orders o
     WHERE o.coupon_id = p_coupon
       AND o.id IS DISTINCT FROM p_except
       AND (o.status = 'paid'
            OR (o.status = 'pending' AND o.expires_at > now()))
  $$;
REVOKE ALL ON FUNCTION app.coupon_uses(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.coupon_uses(uuid, uuid) TO app_user;

-- The code typed, at this event; null for none. Case and spaces around it
-- don't matter.
CREATE FUNCTION app.find_coupon(p_event uuid, p_code text)
  RETURNS public.coupons
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT c.* FROM public.coupons c
     WHERE c.event_id = p_event AND c.code = upper(btrim(coalesce(p_code, '')))
  $$;
REVOKE ALL ON FUNCTION app.find_coupon(uuid, text) FROM PUBLIC;

-- Checkout's check, under the event's lock: the code if it can take this
-- many places of this ticket now, otherwise why not.
CREATE FUNCTION app.check_coupon(p_event uuid, p_ticket uuid, p_code text,
  p_quantity integer, p_except uuid)
  RETURNS public.coupons
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  cp public.coupons%ROWTYPE;
  left_over bigint;
BEGIN
  cp := app.find_coupon(p_event, p_code);
  IF cp.id IS NULL OR NOT cp.active THEN
    RAISE EXCEPTION 'coupon: invalid' USING ERRCODE = 'P0001';
  END IF;
  IF cp.starts_at IS NOT NULL AND cp.starts_at > now() THEN
    RAISE EXCEPTION 'coupon: not yet' USING ERRCODE = 'P0001';
  END IF;
  IF cp.ends_at IS NOT NULL AND cp.ends_at <= now() THEN
    RAISE EXCEPTION 'coupon: ended' USING ERRCODE = 'P0001';
  END IF;
  IF NOT cp.all_tickets AND NOT EXISTS (
    SELECT 1 FROM public.coupon_tickets ct
     WHERE ct.coupon_id = cp.id AND ct.ticket_type_id = p_ticket
  ) THEN
    RAISE EXCEPTION 'coupon: other ticket' USING ERRCODE = 'P0001';
  END IF;
  IF cp.max_uses IS NOT NULL THEN
    left_over := cp.max_uses - app.coupon_uses(cp.id, p_except);
    IF left_over <= 0 THEN
      RAISE EXCEPTION 'coupon: used up' USING ERRCODE = 'P0001';
    END IF;
    IF left_over < p_quantity THEN
      RAISE EXCEPTION 'coupon: only % left', left_over USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN cp;
END
$$;
REVOKE ALL ON FUNCTION app.check_coupon(uuid, uuid, text, integer, uuid) FROM PUBLIC;

-- For the event page: what a code does to each paid ticket it is for, if it
-- can be used now. Nothing for a code that can't: the page says so without
-- saying why, and tries are counted per network by the server.
CREATE FUNCTION app.coupon_preview(p_event uuid, p_code text)
  RETURNS TABLE (code text, ticket_id uuid, price_minor bigint, uses_left bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  cp public.coupons%ROWTYPE;
  left_over bigint;
BEGIN
  cp := app.find_coupon(p_event, p_code);
  IF cp.id IS NULL OR NOT cp.active
     OR (cp.starts_at IS NOT NULL AND cp.starts_at > now())
     OR (cp.ends_at IS NOT NULL AND cp.ends_at <= now()) THEN
    RETURN;
  END IF;
  IF cp.max_uses IS NOT NULL THEN
    left_over := cp.max_uses - app.coupon_uses(cp.id);
    IF left_over <= 0 THEN
      RETURN;
    END IF;
  END IF;
  RETURN QUERY
    SELECT cp.code, t.id, app.coupon_price(t.price_minor, cp.kind, cp.value),
           left_over
      FROM public.ticket_types t
     WHERE t.event_id = p_event AND t.price_minor > 0
       AND (cp.all_tickets OR EXISTS (
             SELECT 1 FROM public.coupon_tickets ct
              WHERE ct.coupon_id = cp.id AND ct.ticket_type_id = t.id));
END
$$;
REVOKE ALL ON FUNCTION app.coupon_preview(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.coupon_preview(uuid, text) TO app_user;

-- Whether the event page offers "Have a discount code?": some code is on
-- and hasn't ended.
CREATE FUNCTION app.event_has_coupons(p_event uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM public.coupons c
       WHERE c.event_id = p_event AND c.active
         AND (c.ends_at IS NULL OR c.ends_at > now()))
  $$;
REVOKE ALL ON FUNCTION app.event_has_coupons(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.event_has_coupons(uuid) TO app_user;

-- ---------------------------------------------------------------------------
-- Checkout, with a code
--
-- As 20261218110000_waitlist_offers, and: the code is checked after the
-- guest's own live order is found (so resuming it doesn't count its own
-- places against the code); the price is the code's; a resumed order must
-- have the same code and list price; a place at ₹0 is confirmed at once.
-- ---------------------------------------------------------------------------

DROP FUNCTION app.begin_checkout(uuid, uuid, text, text, jsonb, integer, jsonb, text);

CREATE FUNCTION app.begin_checkout(
  p_event uuid,
  p_ticket uuid,
  p_name text,
  p_email text,
  p_answers jsonb,
  p_quantity integer,
  p_team jsonb,
  p_invite text DEFAULT NULL,
  p_coupon text DEFAULT NULL
)
  RETURNS TABLE (order_id uuid, outcome text, total_minor bigint,
    currency text, purchaser_phone text, expires_at timestamptz,
    payment_session_id text, registration_id uuid, ticket_code text,
    send_pass boolean, attendee_name text, attendee_email text)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  ev public.events%ROWTYPE;
  tk public.ticket_types%ROWTYPE;
  name_clean text := btrim(coalesce(p_name, ''));
  email_clean text := lower(btrim(coalesce(p_email, '')));
  held public.registrations%ROWTYPE;
  resend boolean;
  pending public.orders%ROWTYPE;
  has_pending boolean;
  phone_field uuid;
  phone text;
  cp public.coupons%ROWTYPE;
  price bigint;
  fee record;
  share bigint;
  total bigint;
  owner uuid;
  invite uuid;
  team jsonb;
  new_order public.orders%ROWTYPE;
  booking uuid;
  seat integer;
  seat_name text;
  seat_email text;
  new_id uuid;
  first_id uuid;
BEGIN
  IF length(name_clean) NOT BETWEEN 1 AND 120
     OR length(email_clean) NOT BETWEEN 3 AND 254
     OR email_clean !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$'
     OR p_quantity IS NULL OR p_quantity NOT BETWEEN 1 AND 50
     OR length(coalesce(p_coupon, '')) > 60 THEN
    RAISE EXCEPTION 'registration: bad input' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO ev FROM public.events e WHERE e.id = p_event FOR NO KEY UPDATE;
  IF NOT FOUND OR ev.status = 'draft' THEN
    RAISE EXCEPTION 'registration: unavailable' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO tk FROM public.ticket_types t
   WHERE t.id = p_ticket AND t.event_id = p_event;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'registration: unavailable' USING ERRCODE = 'P0001';
  END IF;

  -- An invitation lets them past "Invite only", for its own ticket.
  invite := app.check_invite(p_event, p_ticket, email_clean, p_invite);
  PERFORM app.registration_gate(ev, tk, invite IS NOT NULL);
  IF tk.price_minor = 0 THEN
    RAISE EXCEPTION 'registration: not paid' USING ERRCODE = 'P0001';
  END IF;
  IF ev.currency IS DISTINCT FROM 'INR' THEN
    RAISE EXCEPTION 'registration: currency' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.orders o SET status = 'expired'
   WHERE o.event_id = p_event AND o.status = 'pending'
     AND o.expires_at <= now();

  -- One booking per email, as register_self.
  SELECT * INTO held FROM public.registrations r
   WHERE r.event_id = p_event AND r.attendee_email = email_clean
     AND r.status <> 'cancelled'
   ORDER BY r.created_at, r.booking_seat NULLS FIRST
   LIMIT 1;
  IF FOUND THEN
    resend := held.status = 'confirmed' AND (
      held.ticket_sent_at IS NULL
      OR held.ticket_sent_at < now() - interval '1 minute');
    IF resend THEN
      UPDATE public.registrations r SET ticket_sent_at = now()
       WHERE r.id = held.id
          OR (held.booking_id IS NOT NULL AND held.team_name IS NULL
              AND r.booking_id = held.booking_id AND r.status = 'confirmed');
    END IF;
    RETURN QUERY
      SELECT NULL::uuid, 'exists'::text, NULL::bigint, NULL::text,
        NULL::text, NULL::timestamptz, NULL::text, r.id, r.ticket_code, resend,
        r.attendee_name, r.attendee_email
        FROM public.registrations r
       WHERE r.id = held.id
          OR (held.booking_id IS NOT NULL AND held.team_name IS NULL
              AND r.booking_id = held.booking_id AND r.status = 'confirmed')
       ORDER BY r.booking_seat NULLS FIRST;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.blocked_contacts b
     WHERE b.event_id = p_event AND b.kind = 'email' AND b.value = email_clean
  ) THEN
    RAISE EXCEPTION 'blocked contact' USING ERRCODE = 'P0001';
  END IF;

  PERFORM app.check_answers(p_event, p_answers);
  team := app.clean_team(p_event, tk, email_clean, p_team, p_quantity);
  IF team IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.blocked_contacts b
      JOIN jsonb_array_elements(team -> 'members') m
        ON b.value = m.value ->> 'email'
     WHERE b.event_id = p_event AND b.kind = 'email'
  ) THEN
    RAISE EXCEPTION 'blocked contact' USING ERRCODE = 'P0001';
  END IF;

  phone_field := app.checkout_phone_field(p_event);
  IF phone_field IS NULL THEN
    RAISE EXCEPTION 'registration: no phone' USING ERRCODE = 'P0001';
  END IF;
  SELECT a.value #>> '{}' INTO phone
    FROM jsonb_to_recordset(p_answers) AS a(field_id uuid, value jsonb)
   WHERE a.field_id = phone_field;
  IF phone IS NULL OR phone !~ '^\+[0-9]{8,15}$' THEN
    RAISE EXCEPTION 'registration: no phone' USING ERRCODE = 'P0001';
  END IF;

  -- A live order for this email: resumed only for the same name and phone,
  -- so typing someone else's email can't open their payment, which shows
  -- their phone number. Anyone else waits until it ends.
  SELECT * INTO pending FROM public.orders o
   WHERE o.event_id = p_event AND o.purchaser_email = email_clean
     AND o.status = 'pending' AND o.expires_at > now()
   ORDER BY o.created_at DESC
   LIMIT 1;
  has_pending := FOUND;
  IF has_pending AND (pending.purchaser_phone <> phone
                      OR pending.purchaser_name <> name_clean) THEN
    RAISE EXCEPTION 'registration: in progress' USING ERRCODE = 'P0001';
  END IF;

  -- The code, if one was given; its own live order doesn't count against it.
  price := tk.price_minor;
  IF btrim(coalesce(p_coupon, '')) <> '' THEN
    cp := app.check_coupon(p_event, p_ticket, p_coupon, p_quantity,
      CASE WHEN has_pending THEN pending.id END);
    price := app.coupon_price(tk.price_minor, cp.kind, cp.value);
  END IF;

  -- Each ticket's fee, as if booked one by one.
  SELECT * INTO fee FROM app.paid_fee(price);

  IF has_pending THEN
    -- Resumed only at today's amounts: if the price, the code, who pays
    -- the fee or the fee itself changed since, it's let go and made again,
    -- so the guest is never asked for a total other than the one shown.
    IF pending.quantity = p_quantity AND pending.ticket_type_id = p_ticket
       AND pending.team IS NOT DISTINCT FROM team
       AND pending.currency = ev.currency
       AND pending.coupon_id IS NOT DISTINCT FROM cp.id
       AND coalesce(pending.list_price_minor, pending.price_minor) = tk.price_minor
       AND pending.price_minor = price
       AND pending.fee_paid_by = tk.fee_paid_by
       AND pending.gateway_fee_minor = fee.gateway * p_quantity
       AND pending.platform_fee_minor = fee.platform * p_quantity THEN
      RETURN QUERY SELECT pending.id, 'resumed'::text, pending.total_minor,
        pending.currency, pending.purchaser_phone, pending.expires_at,
        pending.payment_session_id, NULL::uuid, NULL::text, false,
        NULL::text, NULL::text;
      RETURN;
    END IF;
    UPDATE public.orders SET status = 'expired' WHERE id = pending.id;
  END IF;

  PERFORM app.check_booking_size(ev, tk, p_quantity);
  IF tk.fee_paid_by = 'guest' THEN
    share := price * p_quantity;
    total := share + (fee.gateway + fee.platform) * p_quantity;
  ELSE
    total := price * p_quantity;
    share := total - (fee.gateway + fee.platform) * p_quantity;
  END IF;

  -- People waiting come first, and past "Waitlist on" everyone waits.
  IF app.waiting_first(tk) THEN
    RAISE EXCEPTION 'registration: waitlist first' USING ERRCODE = 'P0001';
  END IF;

  SELECT u.id INTO owner FROM public.users u
   WHERE u.id = app.current_user_id() AND u.email = email_clean;

  IF price > 0 THEN
    INSERT INTO public.orders
      (event_id, ticket_type_id, user_id, purchaser_name, purchaser_email,
       purchaser_phone, answers, currency, fee_paid_by, price_minor, quantity,
       gateway_fee_minor, platform_fee_minor, total_minor,
       organizer_share_minor, expires_at, team, invite_id,
       coupon_id, coupon_code, list_price_minor)
    VALUES
      (p_event, p_ticket, owner, name_clean, email_clean, phone, p_answers,
       ev.currency, tk.fee_paid_by, price, p_quantity,
       fee.gateway * p_quantity, fee.platform * p_quantity,
       total, share, now() + interval '20 minutes', team, invite,
       cp.id, cp.code, CASE WHEN cp.id IS NOT NULL THEN tk.price_minor END)
    RETURNING * INTO new_order;

    RETURN QUERY SELECT new_order.id, 'created'::text, new_order.total_minor,
      new_order.currency, new_order.purchaser_phone, new_order.expires_at,
      NULL::text, NULL::uuid, NULL::text, false, NULL::text, NULL::text;
    RETURN;
  END IF;

  -- The code took the whole price: the places are confirmed now, with no
  -- payment. The order is kept, at ₹0, for the code's count and the
  -- organizer's records; it starts as paid_no_place so its own hold doesn't
  -- count against the places, as settling does.
  INSERT INTO public.orders
    (event_id, ticket_type_id, user_id, purchaser_name, purchaser_email,
     purchaser_phone, answers, currency, fee_paid_by, price_minor, quantity,
     gateway_fee_minor, platform_fee_minor, total_minor,
     organizer_share_minor, expires_at, team, invite_id,
     coupon_id, coupon_code, list_price_minor, status, paid_at)
  VALUES
    (p_event, p_ticket, owner, name_clean, email_clean, phone, p_answers,
     ev.currency, tk.fee_paid_by, 0, p_quantity, 0, 0, 0, 0, now(), team,
     invite, cp.id, cp.code, tk.price_minor, 'paid_no_place', now())
  RETURNING * INTO new_order;

  IF p_quantity > 1 OR team IS NOT NULL THEN
    booking := new_order.id;
  END IF;
  FOR seat IN 1..p_quantity LOOP
    IF seat = 1 OR team IS NULL THEN
      seat_name := name_clean;
      seat_email := email_clean;
    ELSE
      seat_name := team -> 'members' -> (seat - 2) ->> 'name';
      seat_email := team -> 'members' -> (seat - 2) ->> 'email';
    END IF;
    INSERT INTO public.registrations
      (event_id, ticket_type_id, user_id, attendee_name, attendee_email,
       status, source, ticket_sent_at, booking_id, booking_seat, team_name)
    VALUES
      (p_event, p_ticket, CASE WHEN seat = 1 OR team IS NULL THEN owner END,
       seat_name, seat_email, 'confirmed', 'paid', now(),
       booking, CASE WHEN booking IS NULL THEN NULL ELSE seat END,
       team ->> 'name')
    RETURNING id INTO new_id;
    IF seat = 1 THEN
      first_id := new_id;
      INSERT INTO public.registration_answers
        (registration_id, event_id, field_id, value, other_text)
      SELECT new_id, p_event, a.field_id, a.value, a.other_text
        FROM jsonb_to_recordset(p_answers)
          AS a(field_id uuid, value jsonb, other_text text);
    END IF;
  END LOOP;

  UPDATE public.orders o SET status = 'paid', registration_id = first_id
   WHERE o.id = new_order.id;

  INSERT INTO public.audit_log (event_id, action, target_id, details)
  VALUES (p_event, 'order.free', new_order.id::text,
    jsonb_build_object('coupon', cp.code, 'quantity', p_quantity,
      'list_price_minor', tk.price_minor, 'registration', first_id));

  RETURN QUERY SELECT new_order.id, 'free'::text, 0::bigint, ev.currency,
      phone, NULL::timestamptz, NULL::text, r.id, r.ticket_code, true,
      r.attendee_name, r.attendee_email
    FROM public.registrations r
   WHERE r.id = first_id OR (booking IS NOT NULL AND r.booking_id = booking)
   ORDER BY r.booking_seat NULLS FIRST;
END
$$;
REVOKE ALL ON FUNCTION app.begin_checkout(uuid, uuid, text, text, jsonb,
  integer, jsonb, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.begin_checkout(uuid, uuid, text, text, jsonb,
  integer, jsonb, text, text) TO app_user;

-- ---------------------------------------------------------------------------
-- Refunds: nothing to give back on a ₹0 order
--
-- As 20261221090000_refunds, and both leave out an order of ₹0: the
-- organizer can still cancel its places from Guests.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.request_refund(p_order uuid, p_key text,
  p_seats smallint[], p_kind text)
  RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  ev uuid;
  owed bigint;
BEGIN
  SELECT event_id, total_minor INTO ev, owed FROM public.orders WHERE id = p_order;
  IF ev IS NULL OR NOT app.has_two_step() OR NOT app.finance_access(ev) THEN
    RAISE EXCEPTION 'refund: not allowed' USING ERRCODE = '42501';
  END IF;
  IF owed = 0 THEN
    RAISE EXCEPTION 'refund: nothing' USING ERRCODE = 'P0001';
  END IF;
  RETURN app.make_refund(p_order, p_key, p_seats, p_kind, 'organizer');
END
$$;

CREATE OR REPLACE FUNCTION app.queue_auto_refunds(n integer)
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
      AND o.total_minor > 0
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

-- ---------------------------------------------------------------------------
-- Settlements: Cashfree never sees a ₹0 order, so the job doesn't ask.
-- As 20261220090000_settlements, and leaves them out.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.unsettled_orders(n integer, age interval)
  RETURNS TABLE (order_id uuid, paid_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT o.id, o.paid_at FROM public.orders o
     WHERE o.settled_at IS NULL AND o.status IN ('paid', 'paid_no_place')
       AND o.total_minor > 0
       AND o.paid_at <= now() - age
     ORDER BY o.paid_at, o.id
     LIMIT least(greatest(n, 1), 500)
  $$;
