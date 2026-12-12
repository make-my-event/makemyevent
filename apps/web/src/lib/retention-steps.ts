/**
 * When the retention job (retention.ts) warns and erases an unused account.
 * Pure, so it can be tested.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
/** Erased after this long without signing in. */
export const ERASE_AFTER_MS = 3 * 365 * DAY_MS;
/** Warned this long before, so the warning comes at least 48 hours ahead. */
export const WARN_BEFORE_MS = 7 * DAY_MS;

export type AuthUser = {
	id: string;
	email?: string;
	last_sign_in_at?: string | null;
	created_at: string;
};

/** When someone last signed in, or joined if they never have. */
export function lastSeen(user: AuthUser): number {
	return Date.parse(user.last_sign_in_at ?? user.created_at);
}

/** What the job does with one account, by how long it has been unused. */
export function accountStep(idleMs: number): "keep" | "warn" | "erase" {
	if (idleMs >= ERASE_AFTER_MS) return "erase";
	if (idleMs >= ERASE_AFTER_MS - WARN_BEFORE_MS) return "warn";
	return "keep";
}
