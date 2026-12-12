-- ---------------------------------------------------------------------------
-- A guest passes their ticket to someone else (Luma's "Transfer", Tito's
-- "Reassign"), on a ticket type whose host turned Transfers on.
--
-- Luma's flow: the holder names the new person by email; the place stays
-- the holder's until the new person accepts, from the emailed link, and
-- answers the event's questions. Until then the holder's pass still works
-- and they may take the transfer back. A check-in, a cancellation or the
-- event starting ends it.
--
-- Accepted, the new person gets a place of their own: a new registration,
-- so a new id, ticket code and pass link. The holder's is cancelled in the
-- same transaction (the place counts move -1 then +1, so no limit is
-- crossed), and the new one points back at it (transferred_from_id). Its
-- ticket, booking, team and how it was paid stay as they were: the payment
-- record stays with whoever paid. Any money between the two people is
-- theirs, outside MakeMyEvent.
--
-- Only these functions read or write ticket_transfers. They run as a
-- visitor: the holder's side by the registration and event from their
-- ticket page's signed link (as app.cancel_self), the new person's by the
-- SHA-256 of the token in their email (as ticket invites); the token itself
-- is never stored.
-- ---------------------------------------------------------------------------

CREATE TABLE "ticket_transfers" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "event_id" uuid NOT NULL,
  "from_registration_id" uuid NOT NULL,
  "to_registration_id" uuid,
  "to_name" text NOT NULL,
  "to_email" text NOT NULL,
  "token_hash" bytea NOT NULL,
  -- pending, accepted or withdrawn. One that lapsed (check-in, cancel, the
  -- event starting) stays pending and is read as lapsed.
  "status" text NOT NULL DEFAULT 'pending',
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "decided_at" timestamptz,

  CONSTRAINT "ticket_transfers_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ticket_transfers_event_id_fkey" FOREIGN KEY ("event_id")
    REFERENCES "events" ("id") ON DELETE CASCADE,
  CONSTRAINT "ticket_transfers_from_fkey" FOREIGN KEY ("from_registration_id", "event_id")
    REFERENCES "registrations" ("id", "event_id") ON DELETE CASCADE,
  CONSTRAINT "ticket_transfers_to_fkey" FOREIGN KEY ("to_registration_id")
    REFERENCES "registrations" ("id") ON DELETE SET NULL,
  CONSTRAINT "ticket_transfers_status" CHECK (status IN ('pending', 'accepted', 'withdrawn')),
  CONSTRAINT "ticket_transfers_decided" CHECK ((status = 'pending') = (decided_at IS NULL)),
  CONSTRAINT "ticket_transfers_to_name" CHECK (length(btrim(to_name)) BETWEEN 1 AND 120),
  CONSTRAINT "ticket_transfers_to_email" CHECK (
    to_email = lower(to_email) AND length(to_email) BETWEEN 3 AND 320
    AND to_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  CONSTRAINT "ticket_transfers_token_hash" CHECK (octet_length(token_hash) = 32)
);

CREATE UNIQUE INDEX "ticket_transfers_token_hash_key" ON "ticket_transfers" ("token_hash");
CREATE UNIQUE INDEX "ticket_transfers_to_registration_id_key" ON "ticket_transfers" ("to_registration_id");
-- One waiting transfer per place.
CREATE UNIQUE INDEX "ticket_transfers_one_pending" ON "ticket_transfers" ("from_registration_id")
  WHERE status = 'pending';
CREATE INDEX "ticket_transfers_event_id_idx" ON "ticket_transfers" ("event_id");

-- No grants and no policies: only the functions below touch it.
ALTER TABLE "ticket_transfers" ENABLE ROW LEVEL SECURITY;

-- The place a transferred one came from: once each.
ALTER TABLE "registrations" ADD COLUMN "transferred_from_id" uuid;
CREATE UNIQUE INDEX "registrations_transferred_from_id_key" ON "registrations" ("transferred_from_id");
ALTER TABLE "registrations" ADD CONSTRAINT "registrations_transferred_from_fkey"
  FOREIGN KEY ("transferred_from_id") REFERENCES "registrations" ("id")
  ON DELETE SET NULL ON UPDATE NO ACTION;

-- ---------------------------------------------------------------------------
-- The rules, in one place: whether this place may be passed on now.
-- Null (as false) for no such place.
-- ---------------------------------------------------------------------------

CREATE FUNCTION app.transfer_open(r public.registrations, ev public.events,
  tk public.ticket_types)
  RETURNS text
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public
  AS $$
    SELECT CASE
      WHEN r.status <> 'confirmed' THEN 'gone'
      WHEN NOT tk.transferable THEN 'off'
      WHEN ev.status <> 'published'
        OR (ev.starts_at IS NOT NULL AND now() >= ev.starts_at) THEN 'started'
      WHEN EXISTS (SELECT 1 FROM public.check_ins c WHERE c.registration_id = r.id)
        THEN 'checked in'
      ELSE NULL
    END
  $$;

-- What the ticket page needs: whether Transfer is offered, any transfer
-- waiting for its answer, and, for a place already passed on, to whom.
CREATE FUNCTION app.transfer_state(p_registration uuid, p_event uuid)
  RETURNS TABLE (allowed boolean, pending_name text, pending_email text,
    pending_at timestamptz, given_to text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT app.transfer_open(r, e, t) IS NULL, x.to_name, x.to_email, x.created_at,
           n.attendee_name
      FROM public.registrations r
      JOIN public.events e ON e.id = r.event_id
      JOIN public.ticket_types t ON t.id = r.ticket_type_id
      LEFT JOIN public.ticket_transfers x
        ON x.from_registration_id = r.id AND x.status = 'pending'
      LEFT JOIN public.registrations n ON n.transferred_from_id = r.id
     WHERE r.id = p_registration AND r.event_id = p_event
  $$;

-- Is this email already at the event, holding or waiting?
CREATE FUNCTION app.transfer_taken(p_event uuid, p_email text)
  RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public
  AS $$
    SELECT EXISTS (SELECT 1 FROM public.registrations x
                    WHERE x.event_id = p_event AND x.attendee_email = p_email
                      AND x.status IN ('confirmed', 'waitlisted'))
  $$;

-- ---------------------------------------------------------------------------
-- The holder starts one.
-- ---------------------------------------------------------------------------

CREATE FUNCTION app.start_transfer(p_registration uuid, p_event uuid,
  p_name text, p_email text, p_token_hash bytea)
  RETURNS TABLE (transfer_id uuid, from_name text, from_email text,
    ticket_name text, event_title text, starts_at timestamptz,
    time_zone text, host_email text)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  ev public.events%ROWTYPE;
  r public.registrations%ROWTYPE;
  tk public.ticket_types%ROWTYPE;
  why text;
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_name text := btrim(coalesce(p_name, ''));
  made uuid;
BEGIN
  SELECT * INTO ev FROM public.events e WHERE e.id = p_event FOR NO KEY UPDATE;
  SELECT * INTO r FROM public.registrations x
   WHERE x.id = p_registration AND x.event_id = p_event FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'transfer: gone' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO tk FROM public.ticket_types t WHERE t.id = r.ticket_type_id;
  why := app.transfer_open(r, ev, tk);
  IF why IS NOT NULL THEN
    RAISE EXCEPTION 'transfer: %', why USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM public.ticket_transfers x
              WHERE x.from_registration_id = r.id AND x.status = 'pending') THEN
    RAISE EXCEPTION 'transfer: pending' USING ERRCODE = 'P0001';
  END IF;
  IF length(v_name) NOT BETWEEN 1 AND 120
     OR length(v_email) NOT BETWEEN 3 AND 320
     OR v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
     OR p_token_hash IS NULL OR octet_length(p_token_hash) <> 32 THEN
    RAISE EXCEPTION 'transfer: bad input' USING ERRCODE = 'P0001';
  END IF;
  IF v_email = r.attendee_email THEN
    RAISE EXCEPTION 'transfer: self' USING ERRCODE = 'P0001';
  END IF;
  IF app.transfer_taken(p_event, v_email) THEN
    RAISE EXCEPTION 'transfer: registered' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM public.blocked_contacts b
              WHERE b.event_id = p_event AND b.kind = 'email' AND b.value = v_email) THEN
    RAISE EXCEPTION 'blocked contact' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.ticket_transfers (event_id, from_registration_id, to_name,
    to_email, token_hash)
  VALUES (p_event, r.id, v_name, v_email, p_token_hash)
  RETURNING id INTO made;
  -- Who, by place id; never the new person's email.
  INSERT INTO public.audit_log (event_id, action, target_id, details)
  VALUES (p_event, 'guest.transfer_start', r.id::text,
    jsonb_build_object('transfer', made, 'ticket', r.ticket_type_id));

  RETURN QUERY
    SELECT made, r.attendee_name, r.attendee_email, tk.name, ev.title,
           ev.starts_at, ev.time_zone,
           (SELECT u.email FROM public.users u WHERE u.id = ev.host_user_id);
END
$$;

-- The holder takes it back, before it's accepted. False when none waits.
CREATE FUNCTION app.withdraw_transfer(p_registration uuid, p_event uuid)
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  taken uuid;
BEGIN
  UPDATE public.ticket_transfers x
     SET status = 'withdrawn', decided_at = now()
   WHERE x.from_registration_id = p_registration AND x.event_id = p_event
     AND x.status = 'pending'
  RETURNING x.id INTO taken;
  IF taken IS NULL THEN
    RETURN false;
  END IF;
  INSERT INTO public.audit_log (event_id, action, target_id, details)
  VALUES (p_event, 'guest.transfer_withdraw', p_registration::text,
    jsonb_build_object('transfer', taken));
  RETURN true;
END
$$;

-- ---------------------------------------------------------------------------
-- The new person's side, by their link's token hash.
-- ---------------------------------------------------------------------------

-- What the accept page shows. state: pending, accepted, withdrawn, or
-- lapsed (the holder checked in or cancelled, or the event started).
CREATE FUNCTION app.transfer_view(p_token_hash bytea)
  RETURNS TABLE (state text, event_id uuid, event_title text,
    starts_at timestamptz, time_zone text, ticket_id uuid, ticket_name text,
    from_name text, to_name text, to_email text, to_registration_id uuid,
    key_version integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT CASE
             WHEN x.status <> 'pending' THEN x.status
             WHEN app.transfer_open(r, e, t) IS NOT NULL THEN 'lapsed'
             ELSE 'pending'
           END,
           e.id, e.title, e.starts_at, e.time_zone, t.id, t.name,
           r.attendee_name, x.to_name, x.to_email, x.to_registration_id,
           e.ticket_key_version
      FROM public.ticket_transfers x
      JOIN public.registrations r ON r.id = x.from_registration_id
      JOIN public.events e ON e.id = x.event_id
      JOIN public.ticket_types t ON t.id = r.ticket_type_id
     WHERE x.token_hash = p_token_hash
  $$;

-- Accepting: the holder's place is cancelled and a new one made for the
-- new person, with their name and answers, in one transaction.
CREATE FUNCTION app.accept_transfer(p_token_hash bytea, p_name text,
  p_answers jsonb)
  RETURNS TABLE (registration_id uuid, ticket_code text, attendee_name text,
    attendee_email text, ticket_name text, from_registration_id uuid,
    from_name text, from_email text, event_id uuid)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  x public.ticket_transfers%ROWTYPE;
  ev public.events%ROWTYPE;
  r public.registrations%ROWTYPE;
  tk public.ticket_types%ROWTYPE;
  v_name text := btrim(coalesce(p_name, ''));
  made public.registrations%ROWTYPE;
BEGIN
  SELECT * INTO x FROM public.ticket_transfers t WHERE t.token_hash = p_token_hash;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'transfer: gone' USING ERRCODE = 'P0001';
  END IF;
  -- The event first, as every change to places takes it; then the transfer
  -- and the place, and read the transfer again under its lock.
  SELECT * INTO ev FROM public.events e WHERE e.id = x.event_id FOR NO KEY UPDATE;
  SELECT * INTO x FROM public.ticket_transfers t WHERE t.id = x.id FOR UPDATE;
  IF x.status = 'accepted' THEN
    RAISE EXCEPTION 'transfer: accepted' USING ERRCODE = 'P0001';
  END IF;
  IF x.status = 'withdrawn' THEN
    RAISE EXCEPTION 'transfer: withdrawn' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO r FROM public.registrations g
   WHERE g.id = x.from_registration_id AND g.event_id = x.event_id FOR UPDATE;
  SELECT * INTO tk FROM public.ticket_types t WHERE t.id = r.ticket_type_id;
  IF app.transfer_open(r, ev, tk) IS NOT NULL THEN
    RAISE EXCEPTION 'transfer: lapsed' USING ERRCODE = 'P0001';
  END IF;
  IF length(v_name) NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION 'transfer: bad input' USING ERRCODE = 'P0001';
  END IF;
  IF app.transfer_taken(x.event_id, x.to_email) THEN
    RAISE EXCEPTION 'transfer: registered' USING ERRCODE = 'P0001';
  END IF;
  PERFORM app.check_answers(x.event_id, p_answers);

  -- Out first, so the counts never pass a limit.
  UPDATE public.registrations SET status = 'cancelled' WHERE id = r.id;
  INSERT INTO public.registrations (event_id, ticket_type_id, attendee_name,
    attendee_email, status, source, booking_id, booking_seat, team_name,
    paid_how, paid_amount_minor, invite_id, transferred_from_id)
  VALUES (x.event_id, r.ticket_type_id, v_name, x.to_email, 'confirmed',
    r.source, r.booking_id, r.booking_seat, r.team_name, r.paid_how,
    r.paid_amount_minor, r.invite_id, r.id)
  RETURNING * INTO made;
  INSERT INTO public.registration_answers (registration_id, event_id, field_id,
    value, other_text)
  SELECT made.id, x.event_id, a.field_id, a.value, a.other_text
    FROM jsonb_to_recordset(p_answers) AS a(field_id uuid, value jsonb, other_text text);

  UPDATE public.ticket_transfers
     SET status = 'accepted', decided_at = now(), to_registration_id = made.id
   WHERE id = x.id;
  INSERT INTO public.audit_log (event_id, action, target_id, details)
  VALUES (x.event_id, 'guest.transfer', made.id::text,
    jsonb_build_object('transfer', x.id, 'from', r.id, 'ticket', r.ticket_type_id));

  RETURN QUERY
    SELECT made.id, made.ticket_code, made.attendee_name, made.attendee_email,
           tk.name, r.id, r.attendee_name, r.attendee_email, x.event_id;
END
$$;

REVOKE ALL ON FUNCTION
  app.transfer_open(public.registrations, public.events, public.ticket_types),
  app.transfer_taken(uuid, text),
  app.transfer_state(uuid, uuid),
  app.start_transfer(uuid, uuid, text, text, bytea),
  app.withdraw_transfer(uuid, uuid),
  app.transfer_view(bytea),
  app.accept_transfer(bytea, text, jsonb)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  app.transfer_state(uuid, uuid),
  app.start_transfer(uuid, uuid, text, text, bytea),
  app.withdraw_transfer(uuid, uuid),
  app.transfer_view(bytea),
  app.accept_transfer(bytea, text, jsonb)
TO app_user;

-- ---------------------------------------------------------------------------
-- The accept page lives at makemyevent.org/transfer/{token}: no
-- organization may take "transfer" as its handle (packages/core's
-- RESERVED_HANDLES holds the same list).
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.handle_reserved(handle text)
  RETURNS boolean
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  SET search_path = pg_catalog
  AS $$
    SELECT handle = ANY (ARRAY[
      'about', 'account', 'api', 'auth', 'compare', 'contact', 'dashboard',
      'event', 'events', 'orders', 'pricing', 'privacy-policy',
      'refund-policy', 'signin', 'social-card', 'terms-of-service',
      'transfer', 'use-cases',
      'admin', 'assets', 'billing', 'blog', 'careers', 'checkout', 'docs',
      'explore', 'help', 'home', 'legal', 'login', 'logout', 'new', 'org',
      'orgs', 'organization', 'organizations', 'payments', 'privacy',
      'search', 'settings', 'signout', 'signup', 'static', 'status',
      'support', 'terms', 'tickets', 'www', 'makemyevent'
    ])
  $$;
