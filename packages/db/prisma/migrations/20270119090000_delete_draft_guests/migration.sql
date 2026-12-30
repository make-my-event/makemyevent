-- Deleting a draft takes its guests with it (2026-12-30).
--
-- A team can invite guests while an event is still a draft, but
-- registrations_event_id_fkey (ON DELETE RESTRICT) then refused the
-- delete, and the owner saw an error page. A draft has never been public:
-- its guests are only those the team added, and it has taken no payment.
-- So, just before a draft is deleted, its registrations go (their answers,
-- check-ins and files follow by their own cascades).
--
-- Only a draft: the foreign key still guards every other event. Orders,
-- refunds and withdrawals keep their RESTRICT keys, so anything that ever
-- touched money still stops the delete. Who may delete a draft is
-- unchanged (policy events_delete).

CREATE FUNCTION app.delete_draft_guests() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
AS $$
BEGIN
  IF OLD.status = 'draft' THEN
    DELETE FROM public.registrations WHERE event_id = OLD.id;
  END IF;
  RETURN OLD;
END
$$;
REVOKE ALL ON FUNCTION app.delete_draft_guests() FROM PUBLIC;

CREATE TRIGGER events_delete_draft_guests BEFORE DELETE ON "events"
  FOR EACH ROW EXECUTE FUNCTION app.delete_draft_guests();
