import type { Tx } from "@makemyevent/db";

/**
 * What organizers see of their event's ratings, read through the database
 * functions that keep a bare rating anonymous (event_feedback migration).
 * Empty for anyone who doesn't manage the event.
 */

export type FeedbackTotals = {
	/** Guests whose thank-you asked for a rating. */
	asked: number;
	/** How many gave 1, 2, 3, 4 and 5. */
	counts: [number, number, number, number, number];
	answered: number;
	comments: number;
	/** The average to one decimal, or null with no answers. */
	average: number | null;
};

export type FeedbackComment = {
	id: string;
	guestName: string;
	rating: number;
	comment: string;
	updatedAt: Date;
};

export const COMMENTS_PAGE = 50;

export async function feedbackTotals(
	tx: Tx,
	eventId: string,
): Promise<FeedbackTotals> {
	const [row] = await tx.$queryRaw<
		{
			asked: bigint;
			r1: bigint;
			r2: bigint;
			r3: bigint;
			r4: bigint;
			r5: bigint;
			comments: bigint;
		}[]
	>`SELECT * FROM app.event_feedback_totals(${eventId}::uuid)`;
	const counts = [row?.r1, row?.r2, row?.r3, row?.r4, row?.r5].map((n) =>
		Number(n ?? 0),
	) as FeedbackTotals["counts"];
	const answered = counts.reduce((a, b) => a + b, 0);
	const sum = counts.reduce((a, n, i) => a + n * (i + 1), 0);
	return {
		asked: Number(row?.asked ?? 0),
		counts,
		answered,
		comments: Number(row?.comments ?? 0),
		average: answered ? Math.round((sum / answered) * 10) / 10 : null,
	};
}

/** A page of comments, newest first, after the last one shown. */
export async function feedbackComments(
	tx: Tx,
	eventId: string,
	after: { at: Date; id: string } | null,
): Promise<FeedbackComment[]> {
	const rows = await tx.$queryRaw<
		{
			id: string;
			guest_name: string;
			rating: number;
			comment: string;
			updated_at: Date;
		}[]
	>`SELECT * FROM app.event_feedback_comments(${eventId}::uuid,
		${after?.at ?? null}::timestamptz, ${after?.id ?? null}::uuid,
		${COMMENTS_PAGE + 1})`;
	return rows.map((r) => ({
		id: r.id,
		guestName: r.guest_name,
		rating: r.rating,
		comment: r.comment,
		updatedAt: r.updated_at,
	}));
}
