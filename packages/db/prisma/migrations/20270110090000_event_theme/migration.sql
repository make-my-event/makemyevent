-- Event page colour (design-spec.md, Event page colour): an organizer's own
-- colour, or a linear or radial gradient of two, for their public event
-- page. Stored as they picked it; the page turns it into readable colour
-- when it renders (core eventTheme), so better maths later fixes every
-- event. All four empty is the page as the spec describes it.
--
-- fill: solid, linear or radial. color: #rrggbb in lower case. color_2:
-- the gradient's second colour, set exactly when the fill is a gradient.
-- angle: degrees, for a linear gradient only.

ALTER TABLE "events"
  ADD COLUMN "theme_fill" TEXT,
  ADD COLUMN "theme_color" TEXT,
  ADD COLUMN "theme_color_2" TEXT,
  ADD COLUMN "theme_angle" SMALLINT,
  -- coalesce: a CHECK that comes out NULL passes, and a NULL colour would
  -- make a branch NULL instead of false.
  ADD CONSTRAINT "events_theme_ok" CHECK (coalesce(
    (theme_fill IS NULL AND theme_color IS NULL AND theme_color_2 IS NULL
       AND theme_angle IS NULL)
    OR (theme_fill = 'solid' AND theme_color ~ '^#[0-9a-f]{6}$'
       AND theme_color_2 IS NULL AND theme_angle IS NULL)
    OR (theme_fill = 'radial' AND theme_color ~ '^#[0-9a-f]{6}$'
       AND theme_color_2 ~ '^#[0-9a-f]{6}$' AND theme_angle IS NULL)
    OR (theme_fill = 'linear' AND theme_color ~ '^#[0-9a-f]{6}$'
       AND theme_color_2 ~ '^#[0-9a-f]{6}$'
       AND theme_angle BETWEEN 0 AND 359), false));

-- Organizers change it through the event's own update policy (those who
-- manage the event); everyone who can read the event can read it.
GRANT UPDATE (theme_fill, theme_color, theme_color_2, theme_angle)
  ON "events" TO app_user;
