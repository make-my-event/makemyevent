-- The admin page's decided withdrawals, newest first, as many as it asks
-- for ("Show more"), with each event's title and organization. Read here
-- rather than through the tables: a platform admin is on no event's team,
-- so row security hides draft events, and with them their titles.
-- Platform admins only.
CREATE FUNCTION app.admin_decided_withdrawals(shown int)
  RETURNS TABLE (id uuid, batch_id uuid, event_title text,
    organization_name text, amount_minor bigint, method text,
    destination_hint text, status text, utr text, reason text,
    decided_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF NOT app.is_platform_admin() THEN
    RAISE EXCEPTION 'withdraw: not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT w.id, w.batch_id, e.title, o.name, w.amount_minor, w.method,
           w.destination_hint, w.status, w.utr, w.reason, w.decided_at
    FROM public.withdrawals w
    JOIN public.events e ON e.id = w.event_id
    LEFT JOIN public.organizations o ON o.id = e.organization_id
    WHERE w.status <> 'requested'
    ORDER BY w.decided_at DESC NULLS LAST, w.id DESC
    LIMIT least(greatest(coalesce(shown, 50), 1), 1001);
END
$$;
REVOKE ALL ON FUNCTION app.admin_decided_withdrawals(int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.admin_decided_withdrawals(int) TO app_user;
