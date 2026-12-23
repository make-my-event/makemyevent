import "server-only";
import type { PostEmailKind } from "@makemyevent/core";
import type { Tx } from "@makemyevent/db";

/**
 * How many guests an event's thank-you or sorry email goes to now:
 * confirmed and checked in (the thank-you) or confirmed and not checked in
 * (the sorry email), less those who unsubscribed from the event. The job
 * (lib/post-event-mail.ts) picks the same guests.
 */
export async function audienceCount(
	tx: Tx,
	eventId: string,
	kind: PostEmailKind,
): Promise<number> {
	const checkedIn = kind === "thank_you";
	const [row] = await tx.$queryRaw<{ n: bigint }[]>`
		SELECT count(*) AS n
		FROM registrations r
		WHERE r.event_id = ${eventId}::uuid
			AND r.status = 'confirmed'
			AND ${checkedIn} = EXISTS (
				SELECT 1 FROM check_ins c
				WHERE c.registration_id = r.id AND c.event_id = r.event_id)
			AND NOT EXISTS (
				SELECT 1 FROM event_email_optouts o
				WHERE o.event_id = r.event_id
					AND o.address = lower(btrim(r.attendee_email)))`;
	return Number(row?.n ?? 0);
}

export type SendReport = {
	sent: number;
	delivered: number;
	bounced: number;
	/** Tried three times and given up on. */
	failed: number;
};

/** Who got it, for the organizer's report. */
export async function sendReport(tx: Tx, emailId: string): Promise<SendReport> {
	const [row] = await tx.$queryRaw<
		{ sent: bigint; delivered: bigint; bounced: bigint; failed: bigint }[]
	>`
		SELECT
			count(*) FILTER (WHERE sent_at IS NOT NULL) AS sent,
			count(*) FILTER (WHERE email_state = 'delivered') AS delivered,
			count(*) FILTER (WHERE email_state IN ('bounced', 'complained')) AS bounced,
			count(*) FILTER (WHERE sent_at IS NULL AND attempts >= 3) AS failed
		FROM post_event_email_sends
		WHERE email_id = ${emailId}::uuid`;
	return {
		sent: Number(row?.sent ?? 0),
		delivered: Number(row?.delivered ?? 0),
		bounced: Number(row?.bounced ?? 0),
		failed: Number(row?.failed ?? 0),
	};
}
