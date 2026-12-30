-- At most 5 organizations owned per person (user's decision, 2026-12-30):
-- anyone creates one straight away, and more goes through Contact us. Held
-- on creating one and on taking ownership by transfer; anyone already
-- owning more keeps them.

CREATE FUNCTION app.org_cap() RETURNS integer
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT 5 $$;

CREATE FUNCTION app.organizations_cap() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.owner_user_id = OLD.owner_user_id THEN
    RETURN NEW;
  END IF;
  -- Two creates at once by one person wait for each other, so both can't
  -- count four and make a sixth.
  PERFORM pg_advisory_xact_lock(hashtextextended('org-cap:' || NEW.owner_user_id::text, 0));
  IF (SELECT count(*) FROM public.organizations o
       WHERE o.owner_user_id = NEW.owner_user_id AND o.id <> NEW.id)
     >= app.org_cap() THEN
    RAISE EXCEPTION 'org: too many' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;

REVOKE ALL ON FUNCTION app.org_cap(), app.organizations_cap() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.org_cap() TO app_user;

CREATE TRIGGER organizations_cap
  BEFORE INSERT OR UPDATE OF owner_user_id ON public.organizations
  FOR EACH ROW EXECUTE FUNCTION app.organizations_cap();
