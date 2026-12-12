-- ---------------------------------------------------------------------------
-- Event team changes in the audit log
--
-- Adding someone to an event's team, changing their role and removing them
-- are role changes, which CLAUDE.md puts in the append-only audit log. The
-- database writes them itself, as it does for organization teams
-- (20261212090000_organization_team), so no code path can leave one out.
-- The actor and time are stamped by app.stamp_audit().
--
-- An entry outlives its event, as an organization's do and as GitHub's
-- audit log keeps a deleted repository's: the event id stays, but no longer
-- as a key. A key could only clear itself on delete, which the append-only
-- log refuses, so any draft with a team change could never be deleted.
-- Only drafts are ever deleted (events_delete); deleting one is an entry.
-- ---------------------------------------------------------------------------

ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_event_id_fkey";

CREATE FUNCTION app.audit_event_delete() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  INSERT INTO public.audit_log (event_id, organization_id, action, target_id,
                                details)
    VALUES (OLD.id, OLD.organization_id, 'event.delete', OLD.id::text,
            jsonb_build_object('slug', OLD.slug, 'title', OLD.title,
                               'status', OLD.status));
  RETURN OLD;
END
$$;
REVOKE ALL ON FUNCTION app.audit_event_delete() FROM PUBLIC;

CREATE TRIGGER events_audit_delete
  BEFORE DELETE ON "events"
  FOR EACH ROW EXECUTE FUNCTION app.audit_event_delete();

CREATE FUNCTION app.audit_event_members() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.audit_log (event_id, action, target_id, details)
      VALUES (NEW.event_id, 'event_member.add', NEW.id::text,
              jsonb_build_object('email', NEW.email, 'role', NEW.role));
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.role IS DISTINCT FROM OLD.role THEN
      INSERT INTO public.audit_log (event_id, action, target_id, details)
        VALUES (NEW.event_id, 'event_member.role', NEW.id::text,
                jsonb_build_object('email', NEW.email, 'from', OLD.role,
                                   'to', NEW.role));
    END IF;
  ELSIF TG_OP = 'DELETE' THEN
    -- Gone with the event: nothing is left to point the entry at.
    IF EXISTS (SELECT 1 FROM public.events e WHERE e.id = OLD.event_id) THEN
      INSERT INTO public.audit_log (event_id, action, target_id, details)
        VALUES (OLD.event_id,
                CASE WHEN OLD.user_id = app.current_user_id()
                  THEN 'event_member.leave' ELSE 'event_member.remove' END,
                OLD.id::text,
                jsonb_build_object('email', OLD.email, 'role', OLD.role));
    END IF;
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION app.audit_event_members() FROM PUBLIC;

CREATE TRIGGER event_members_audit
  AFTER INSERT OR UPDATE OF role OR DELETE ON "event_members"
  FOR EACH ROW EXECUTE FUNCTION app.audit_event_members();
