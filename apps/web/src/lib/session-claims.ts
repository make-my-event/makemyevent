/**
 * Who a verified access token names, and which session it belongs to. Pure,
 * so the rules can be tested; the claims must be ones whose signature and
 * expiry were just checked (getCurrentUser in lib/supabase/identity.ts).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type TokenPerson = {
	id: string;
	sessionId: string;
	email?: string | undefined;
	user_metadata: Record<string, unknown>;
};

/**
 * The person, or null: a token for a signed-in person (role authenticated,
 * not the project's own keys) that names them and its session.
 */
export function personOf(claims: Record<string, unknown>): TokenPerson | null {
	const { sub, session_id, role, email, user_metadata } = claims;
	if (
		role !== "authenticated" ||
		typeof sub !== "string" ||
		!UUID.test(sub) ||
		typeof session_id !== "string" ||
		!UUID.test(session_id)
	)
		return null;
	return {
		id: sub,
		sessionId: session_id,
		email: typeof email === "string" ? email : undefined,
		user_metadata:
			user_metadata && typeof user_metadata === "object"
				? (user_metadata as Record<string, unknown>)
				: {},
	};
}
