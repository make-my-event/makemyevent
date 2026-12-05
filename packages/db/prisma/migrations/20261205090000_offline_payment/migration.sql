-- ---------------------------------------------------------------------------
-- How an invited guest on a paid ticket paid
--
-- A guest the team adds (Invite guest, bulk upload, a walk-in at the door)
-- on a paid ticket pays nothing through MakeMyEvent. The team says which it
-- was, as Eventbrite's Add Attendees asks:
--
--   complimentary   a free place: no amount
--   cash, upi,      paid to the organizer directly, outside MakeMyEvent,
--   bank_transfer,  with the amount they took, in the event's currency
--   other
--
-- A record of what the organizer says, not money that moved here: it is
-- not in orders, the ledger or payouts, and carries no platform fee. Money
-- through Cashfree stays on orders (source 'paid').
--
-- Required when such a guest is added with a place on a paid ticket, or
-- moved onto one. A guest added before this, or let in off a waiting list,
-- may have none: the Guests list says "Payment not recorded".
-- ---------------------------------------------------------------------------

ALTER TABLE "registrations"
  ADD COLUMN "paid_how" text,
  ADD COLUMN "paid_amount_minor" bigint,
  ADD CONSTRAINT "registrations_paid_how" CHECK (
    paid_how IN ('complimentary', 'cash', 'upi', 'bank_transfer', 'other')),
  -- ₹0.01 to ₹10,00,000, as a ticket's price may be.
  ADD CONSTRAINT "registrations_paid_amount" CHECK (
    paid_amount_minor BETWEEN 1 AND 100000000),
  -- An amount exactly when it was paid; none for a free place.
  ADD CONSTRAINT "registrations_paid_amount_when" CHECK (
    (paid_how IS NULL OR paid_how = 'complimentary') = (paid_amount_minor IS NULL)),
  -- Only for guests the team added.
  ADD CONSTRAINT "registrations_paid_how_source" CHECK (
    paid_how IS NULL OR source IN ('invite', 'bulk'));

CREATE FUNCTION app.registration_payment() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  price bigint;
BEGIN
  IF NEW.source NOT IN ('invite', 'bulk') THEN
    RETURN NEW;
  END IF;
  SELECT t.price_minor INTO price FROM public.ticket_types t
   WHERE t.id = NEW.ticket_type_id;
  -- A free ticket costs nothing: nothing to record.
  IF coalesce(price, 0) = 0 THEN
    NEW.paid_how := NULL;
    NEW.paid_amount_minor := NULL;
    RETURN NEW;
  END IF;
  IF NEW.paid_how IS NULL AND NEW.status = 'confirmed' AND (
       TG_OP = 'INSERT'
       OR NEW.ticket_type_id IS DISTINCT FROM OLD.ticket_type_id) THEN
    RAISE EXCEPTION 'registration: payment not recorded' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;

REVOKE ALL ON FUNCTION app.registration_payment() FROM PUBLIC;

CREATE TRIGGER registrations_payment
  BEFORE INSERT OR UPDATE OF ticket_type_id, paid_how, paid_amount_minor
  ON "registrations"
  FOR EACH ROW EXECUTE FUNCTION app.registration_payment();

-- The team writes it with the guest, under the policies that already let
-- them add and correct guests.
GRANT INSERT (paid_how, paid_amount_minor), UPDATE (paid_how, paid_amount_minor)
  ON "registrations" TO app_user;
