-- Post Event → Photos and recap: two optional links an organizer adds
-- after the event, a recap video and the full photo album, shown on the
-- public event page once it has ended. Links only, by the user's choice:
-- no photos are uploaded or kept here.
--
-- https only, at most 500 characters (so either fits the thank-you
-- email's button, which holds links to the same rule), no spaces. The app
-- checks each as a web address first (core webUrl).

ALTER TABLE "events"
  ADD COLUMN "recap_video_url" TEXT,
  ADD COLUMN "recap_album_url" TEXT,
  ADD CONSTRAINT "events_recap_video_url_ok" CHECK (
    recap_video_url IS NULL OR (
      char_length(recap_video_url) <= 500
      AND recap_video_url ~ '^https://[^[:space:]]+$')),
  ADD CONSTRAINT "events_recap_album_url_ok" CHECK (
    recap_album_url IS NULL OR (
      char_length(recap_album_url) <= 500
      AND recap_album_url ~ '^https://[^[:space:]]+$'));

-- Organizers change them through the event's own update policy (those who
-- manage the event); everyone who can read the event can read them.
GRANT UPDATE (recap_video_url, recap_album_url) ON "events" TO app_user;
