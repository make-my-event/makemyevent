-- How a guest paid: UPI, card, netbanking and so on, from Cashfree's own
-- record of the successful payment (its payment_group). Shown to the
-- organizer in Finance and its CSV, as MakeMyPass's payment log and
-- Eventbrite's itemized report do. Orders paid before this stay null.

ALTER TABLE public.orders ADD COLUMN payment_method text
  CONSTRAINT orders_payment_method_check CHECK (payment_method IN
    ('upi', 'card', 'net_banking', 'wallet', 'pay_later', 'emi', 'other'));

-- Noted by the payments role after it settles an order, for that order's
-- own successful payment only, and once: a later call changes nothing.
CREATE FUNCTION app.note_payment_method(
  p_order uuid, p_cf_payment_id text, p_method text)
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF p_method IS NULL OR p_method NOT IN
     ('upi', 'card', 'net_banking', 'wallet', 'pay_later', 'emi', 'other') THEN
    RAISE EXCEPTION 'bad payment method' USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.orders SET payment_method = p_method
   WHERE id = p_order
     AND cf_payment_id = p_cf_payment_id
     AND status IN ('paid', 'paid_no_place')
     AND payment_method IS NULL;
END
$$;

REVOKE ALL ON FUNCTION app.note_payment_method(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.note_payment_method(uuid, text, text)
  TO app_payments;
