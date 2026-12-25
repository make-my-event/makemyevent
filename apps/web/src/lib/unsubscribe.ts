import "server-only";
import { asVisitor } from "./db";
import { masterKey } from "./pass-token";
import { readUnsubscribe } from "./unsubscribe-token";

/**
 * A guest leaving an event's optional emails (its thank-you and sorry
 * email), from a link the server signed for their address. Passes and
 * other emails a guest needs still go. Safe to do twice.
 */
export async function unsubscribe(token: string): Promise<boolean> {
	const master = masterKey();
	const read = master ? readUnsubscribe(master, token) : null;
	if (!read) return false;
	await asVisitor(
		(tx) =>
			tx.$executeRaw`SELECT app.event_email_optout(${read.eventId}::uuid, ${read.address})`,
	);
	return true;
}
