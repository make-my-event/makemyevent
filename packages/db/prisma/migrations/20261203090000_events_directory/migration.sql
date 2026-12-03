-- The public events directory (/events).

-- The town or city of an in-person venue, as the address search names it
-- ("Kochi"), for the directory's cards and its City filter. Set when the
-- organizer picks a place; empty for an address typed by hand, for online
-- events, and for events saved before this column, whose cards show the
-- venue's name instead.
ALTER TABLE "events" ADD COLUMN "venue_city" TEXT;
ALTER TABLE "events" ADD CONSTRAINT "events_venue_city_length"
  CHECK (length(venue_city) <= 100);
GRANT INSERT (venue_city), UPDATE (venue_city) ON "events" TO app_user;

-- Every directory query starts from the listed events in date order.
CREATE INDEX "events_listed_starts_at_idx" ON "events"("listed", "starts_at");
