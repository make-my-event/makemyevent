/** Why an account can't be deleted yet, said to its owner. */

/** What stands in the way, as the database names it (app.account_deletion_blockers). */
export type Blocker =
	| "ticket_ahead"
	| "hosts_event"
	| "owns_organization"
	| "withdrawal";

export const BLOCKER_TEXT: Record<Blocker, string> = {
	ticket_ahead:
		"You have a ticket to an event that hasn't ended. Cancel it, or wait until the event is over.",
	hosts_event:
		"You host an event that people are part of. Remove it once it's over, or cancel it first.",
	owns_organization:
		"You own an organization. Hand it to one of its admins, or delete it.",
	withdrawal:
		"You have a withdrawal waiting, or one paid in the last 60 days. Try again after that.",
};

function isBlocker(value: string): value is Blocker {
	return value in BLOCKER_TEXT;
}

/** The reasons, from "account: a,b". */
export function blockersIn(message: string): Blocker[] {
	const match = /account: ([a-z_,]+)/.exec(message);
	return (match?.[1] ?? "").split(",").filter(isBlocker);
}
