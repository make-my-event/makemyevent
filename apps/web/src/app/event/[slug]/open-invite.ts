import "server-only";
import { asVisitor } from "@/lib/db";
import { limited } from "@/lib/rate-limit";

/**
 * Which invite-only ticket a share link's token or a typed access code
 * opens on the event page, before anyone registers: the database answers
 * only for an invite that is on, not ended and not used up
 * (app.invite_preview). Tries are counted per network, since a code is
 * short enough to guess at speed.
 *
 * Only what to show: registering checks the invite again, under the
 * event's lock (app.check_invite).
 */

export type OpenedInvite = {
	ticketId: string;
	/** As given, to send back when registering. */
	secret: string;
	/** An email invitation's address, to start the form with. */
	email: string | null;
};

export async function openInvite(
	eventId: string,
	secret: string,
): Promise<OpenedInvite | null> {
	if (secret.length < 4 || secret.length > 200) return null;
	const slow = await limited("event.invite_check", {});
	if (slow) return null;
	const rows = await asVisitor(
		(tx) =>
			tx.$queryRaw<{ ticket_id: string; kind: string; email: string | null }[]>`
			SELECT ticket_id::text, kind, email
			  FROM app.invite_preview(${eventId}::uuid, ${secret})`,
	);
	const row = rows[0];
	if (!row) return null;
	return {
		ticketId: row.ticket_id,
		secret,
		email: row.kind === "email" ? row.email : null,
	};
}
