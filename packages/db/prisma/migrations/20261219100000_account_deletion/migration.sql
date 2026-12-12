-- ---------------------------------------------------------------------------
-- Deleting your own account
--
-- Following Eventbrite's "Close your account": not while you hold a ticket
-- to an event still ahead, host a live event, own an organization, or have a
-- withdrawal waiting or paid in the last 60 days. Each of those needs a
-- person to answer for it; the screen says which, and what to do first.
--
-- Otherwise, as GitHub does with its "ghost" user, the row stays under an
-- anonymous name: everything personal goes, and what the law and the books
-- keep (paid orders, withdrawals, the audit log) still points at one id.
--
--   gone     your drafts with nobody in them, your places on every team,
--            your free registrations with their answers and check-ins, the
--            answers and check-ins of paid ones, your bank, UPI and PAN
--            details, your recovery codes, your name and email
--   kept     paid registrations and their orders (tax law; the purchaser's
--            email stays on the order, as the privacy policy says), unlinked
--            from you; the audit log, which this adds to
--
-- The sign-in itself (Supabase Auth: Google, email, authenticator, every
-- session) is deleted by the app in the same transaction, before it
-- commits (apps/web/src/app/account/(page)/security/delete-actions.ts).
-- ---------------------------------------------------------------------------

-- What stands in the way of erasing this person. Internal: granted to no
-- one; app.account_deletion_blockers() asks it for the caller.
CREATE FUNCTION app.account_blockers_of(target uuid) RETURNS text[]
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT array_remove(ARRAY[
      CASE WHEN EXISTS (
        SELECT 1 FROM public.registrations r
          JOIN public.events e ON e.id = r.event_id
         WHERE r.user_id = target
           AND r.status IN ('confirmed', 'waitlisted')
           AND e.removed_at IS NULL
           AND e.status NOT IN ('cancelled', 'completed')
           AND coalesce(e.ends_at, e.starts_at, now()) >= now())
        THEN 'ticket_ahead' END,
      CASE WHEN EXISTS (
        SELECT 1 FROM public.events e
         WHERE e.host_user_id = target
           AND e.removed_at IS NULL
           AND (e.status <> 'draft'
                OR EXISTS (SELECT 1 FROM public.registrations r WHERE r.event_id = e.id)
                OR EXISTS (SELECT 1 FROM public.event_members m WHERE m.event_id = e.id)))
        THEN 'hosts_event' END,
      CASE WHEN EXISTS (
        SELECT 1 FROM public.organizations o
         WHERE o.owner_user_id = target)
        THEN 'owns_organization' END,
      CASE WHEN EXISTS (
        SELECT 1 FROM public.withdrawals w
         WHERE w.requested_by = target
           AND (w.status = 'requested'
                OR (w.status = 'paid' AND w.decided_at > now() - interval '60 days')))
        THEN 'withdrawal' END
    ], NULL)
  $$;
REVOKE ALL ON FUNCTION app.account_blockers_of(uuid) FROM PUBLIC;

-- For the screen: what stands in the way of deleting one's own account.
CREATE FUNCTION app.account_deletion_blockers() RETURNS text[]
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$ SELECT app.account_blockers_of(app.current_user_id()) $$;
REVOKE ALL ON FUNCTION app.account_deletion_blockers() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.account_deletion_blockers() TO app_user;

-- Erases one person, as described above, and says what it did; the
-- caller has checked app.account_blockers_of(). Internal: granted to no
-- one. Used by app.delete_my_account() and by the retention job for an
-- account unused for three years (20261219110000_retention).
CREATE FUNCTION app.erase_account(me uuid, why text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  drafts integer;
  erased integer;
  kept integer;
BEGIN

  -- Drafts nobody else is in; each delete is in the audit log.
  DELETE FROM public.events e
   WHERE e.host_user_id = me AND e.removed_at IS NULL AND e.status = 'draft';
  GET DIAGNOSTICS drafts = ROW_COUNT;

  -- Their places on teams; each is in the audit log as leaving.
  DELETE FROM public.event_members m WHERE m.user_id = me;
  DELETE FROM public.organization_members m WHERE m.user_id = me;

  -- Registrations without a payment go, with answers and check-ins.
  DELETE FROM public.registrations r
   WHERE r.user_id = me
     AND NOT EXISTS (SELECT 1 FROM public.orders o WHERE o.registration_id = r.id);
  GET DIAGNOSTICS erased = ROW_COUNT;
  -- Paid ones stay for their order, without what was answered.
  DELETE FROM public.registration_answers a
   USING public.registrations r
   WHERE a.registration_id = r.id AND r.user_id = me;
  DELETE FROM public.check_ins c
   USING public.registrations r
   WHERE c.registration_id = r.id AND r.user_id = me;
  UPDATE public.registrations SET user_id = NULL WHERE user_id = me;
  GET DIAGNOSTICS kept = ROW_COUNT;
  UPDATE public.orders SET user_id = NULL WHERE user_id = me;

  DELETE FROM public.payout_details d WHERE d.user_id = me;
  DELETE FROM public.billing_details d WHERE d.user_id = me;
  DELETE FROM public.recovery_codes c WHERE c.user_id = me;
  DELETE FROM public.two_step_tries t WHERE t.user_id = me;
  DELETE FROM public.platform_admins a WHERE a.user_id = me;

  UPDATE public.users
     SET email = 'deleted-' || me::text || '@deleted.invalid',
         display_name = 'Deleted user'
   WHERE id = me;

  INSERT INTO public.audit_log (action, target_id, details)
  VALUES (why, me::text,
    jsonb_build_object('drafts_deleted', drafts,
      'registrations_erased', erased, 'paid_registrations_kept', kept));

  RETURN jsonb_build_object('drafts_deleted', drafts,
    'registrations_erased', erased, 'paid_registrations_kept', kept);
END
$$;
REVOKE ALL ON FUNCTION app.erase_account(uuid, text) FROM PUBLIC;

-- The signed-in person deletes their own account.
CREATE FUNCTION app.delete_my_account() RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  me uuid := app.current_user_id();
  who public.users;
  blockers text[];
BEGIN
  IF me IS NULL THEN
    RAISE EXCEPTION 'account: signed out' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO who FROM public.users u WHERE u.id = me FOR UPDATE;
  IF NOT FOUND OR who.email LIKE '%@deleted.invalid' THEN
    RAISE EXCEPTION 'account: gone' USING ERRCODE = 'P0001';
  END IF;
  blockers := app.account_blockers_of(me);
  IF cardinality(blockers) > 0 THEN
    RAISE EXCEPTION 'account: %', array_to_string(blockers, ',')
      USING ERRCODE = 'P0001';
  END IF;
  RETURN app.erase_account(me, 'account.delete');
END
$$;
REVOKE ALL ON FUNCTION app.delete_my_account() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.delete_my_account() TO app_user;
