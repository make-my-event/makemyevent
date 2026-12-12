/**
 * How long a sign-in lasts, decided on the server from signed tokens alone.
 * Pure: no Supabase, no request, so every rule can be tested. The middleware
 * loads this file, so it uses no Node modules.
 *
 *   30 days  from signing in, however active: then sign in again
 *            (OWASP ASVS 4.0.3, V3.3: 30 days for a remembered session)
 *    7 days  without any use: then sign in again
 *
 * Supabase's own time-box and inactivity settings need the Pro plan and
 * only stop the next refresh, so the server ends these itself. Actions that
 * move money, change a team or delete also ask for a fresh code
 * (sensitiveAction in require-user.ts).
 */

export const SESSION_MAX_SECONDS = 30 * 24 * 60 * 60;
export const SESSION_IDLE_SECONDS = 7 * 24 * 60 * 60;

export type SessionEnd = "too_old" | "idle";

type Claims = { amr?: unknown; exp?: unknown };

/**
 * When this session signed in, in seconds: its first way of proving who it
 * is (Google, an email link). Supabase keeps these in every token it
 * refreshes, each with its time. Null if the token carries none.
 */
export function signedInAt(claims: Claims): number | null {
	if (!Array.isArray(claims.amr)) return null;
	let first: number | null = null;
	for (const entry of claims.amr as { timestamp?: unknown }[]) {
		const at = entry?.timestamp;
		if (typeof at === "number" && Number.isFinite(at))
			first = first === null ? at : Math.min(first, at);
	}
	return first;
}

/**
 * Whether a session must end now, and why; null to go on.
 *
 * `current` is the token Supabase has just verified (and refreshed, if it
 * had to). `previous` is the token the browser came with, when it had
 * expired and was verified with its expiry ignored: while someone uses the
 * site a token is refreshed within the hour, so an expired token's expiry
 * is within an hour of their last use.
 */
export function sessionEnd(
	current: Claims,
	previous: Claims | null,
	nowSeconds: number,
): SessionEnd | null {
	const start = signedInAt(current);
	if (start !== null && nowSeconds - start > SESSION_MAX_SECONDS)
		return "too_old";
	const lastUse = previous?.exp;
	if (
		typeof lastUse === "number" &&
		Number.isFinite(lastUse) &&
		nowSeconds - lastUse > SESSION_IDLE_SECONDS
	)
		return "idle";
	return null;
}
