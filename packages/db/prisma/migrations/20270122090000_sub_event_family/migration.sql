-- Sub-events, part 2: what the public page cache needs to keep a main event
-- and its sub-events fresh together (apps/web/src/lib/public-event.ts).
--
-- A main event's page lists its sub-events, and each sub-event's page shows
-- its main event and the others beside it, so an edit to any one of them
-- must clear the cached pages of all of them. The cache learns who belongs
-- together from these two functions. They return ids only, never an
-- event's fields: what a page shows is still read under row-level security.

-- The event at an address, whatever its status, unless it was removed: the
-- page cache files a draft (or a sub-event of a draft) under its id, so the
-- entry clears when it or its main event is published.
CREATE FUNCTION app.event_id_at(target_slug text) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT e.id FROM public.events e
     WHERE e.slug = target_slug AND e.removed_at IS NULL
  $$;

-- An event's family: its main event (or itself) and every sub-event of
-- that, at most 31 ids (app.sub_event_cap). Through the primary key and the
-- (parent_id, starts_at) index.
CREATE FUNCTION app.event_family(target uuid) RETURNS uuid[]
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    WITH root AS (
      SELECT coalesce(e.parent_id, e.id) AS id
        FROM public.events e WHERE e.id = target
    )
    SELECT coalesce(array_agg(e.id ORDER BY e.id), ARRAY[]::uuid[])
      FROM root, public.events e
     WHERE e.id = root.id OR e.parent_id = root.id
  $$;

REVOKE ALL ON FUNCTION app.event_id_at(text), app.event_family(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.event_id_at(text), app.event_family(uuid) TO app_user;
