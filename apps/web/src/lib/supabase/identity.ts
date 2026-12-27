import "server-only";
import type { User } from "@supabase/supabase-js";
import { cache } from "react";
import { asUser } from "../db";
import { personOf, type TokenPerson } from "../session-claims";
import { timed } from "../timing";
import {
	type Assurance,
	assuranceFrom,
	assuranceOf,
	claimsOf,
} from "../two-step";
import { createClient } from "./server";

/**
 * A signed-in person, and how strongly this session has proved it: what a
 * page or action needs to decide what they may see or do.
 */
export type CurrentUser = TokenPerson & Assurance;

/** The same, with Supabase's full record: authenticators, sign-in times. */
export type LiveUser = User & Assurance & { sessionId: string };

type SessionState = { alive: boolean; has_authenticator: boolean };

/**
 * The verified user, for anything that gates access or reads their data.
 *
 * Two checks, both on our side, with no call to Supabase's Auth server:
 *
 *   1. The access token is genuine and unexpired: its signature is checked
 *      here with the project's public key (getClaims; Supabase's library
 *      keeps the key in memory and fetches a new one when keys rotate).
 *   2. Its session is still alive, asked of the database
 *      (app.session_state, 20270105090000): signing out, or ending the
 *      session from another device, deletes it, so the next request is
 *      refused at once and not only when the token expires (OWASP ASVS
 *      3.3.1). A banned or deleted account is refused the same way.
 *
 * Anything that fails, or errors, is nobody signed in. cache() keeps it to
 * once per request however many components ask.
 *
 * The level (aal) is read from the token just verified, with the database's
 * answer on whether an authenticator is still on the account. On its own it
 * lets no one in: pages and actions ask requireUser or actingUser
 * (lib/require-user.ts), and the database gives an owner, admin or organizer
 * their role only at aal2.
 */
export const getCurrentUser = cache(async (): Promise<CurrentUser | null> => {
	const supabase = await createClient();
	const {
		data: { session },
	} = await supabase.auth.getSession();
	if (!session) return null;
	// Nothing in the session is believed before this: it came from a cookie.
	const { data, error } = await timed("auth.getClaims", () =>
		supabase.auth.getClaims(session.access_token),
	);
	if (error || !data) return null;
	const claims = data.claims as Record<string, unknown>;
	const person = personOf(claims);
	if (!person) return null;

	let state: SessionState | undefined;
	try {
		// The level is not needed to ask, and not yet known: the strictest.
		[state] = await asUser(
			{ id: person.id, aal: "aal1", hasAuthenticator: true },
			(tx) => tx.$queryRaw<SessionState[]>`
				SELECT alive, has_authenticator FROM app.session_state(${person.sessionId}::uuid)
			`,
		);
	} catch {
		return null;
	}
	if (!state?.alive) return null;

	return { ...person, ...assuranceFrom(claims, state.has_authenticator) };
});

/**
 * The verified user as Supabase's Auth server has them now, with their
 * authenticators: for the few places that set up, check or remove a second
 * step. It costs a round trip to Supabase, so every other place uses
 * getCurrentUser.
 */
export const getLiveUser = cache(async (): Promise<LiveUser | null> => {
	const supabase = await createClient();
	const {
		data: { session },
	} = await supabase.auth.getSession();
	if (!session) return null;
	const {
		data: { user },
	} = await timed("auth.getUser", () =>
		supabase.auth.getUser(session.access_token),
	);
	if (!user) return null;
	// Supabase has just accepted this token, so its claims can be read.
	const sessionId = claimsOf(session.access_token).session_id;
	if (typeof sessionId !== "string") return null;
	return {
		...user,
		sessionId,
		...assuranceOf(session.access_token, user.factors),
	};
});
