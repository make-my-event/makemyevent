import "server-only";
import type { FeedbackAnswer } from "@makemyevent/core/post-event-email";
import { asVisitor } from "./db";
import { readFeedback } from "./feedback-token";
import { masterKey } from "./pass-token";

export type FeedbackForm = {
	eventTitle: string;
	guestName: string;
	rating: number | null;
	comment: string | null;
	/** Their thank-you email asked for a rating. */
	asked: boolean;
	/** They may still answer (asked in the last 30 days, checked in). */
	open: boolean;
};

function read(token: string) {
	const master = masterKey();
	return master ? readFeedback(master, token) : null;
}

/** What the guest's page shows, or null for a link that doesn't work. */
export async function feedbackForm(
	token: string,
): Promise<FeedbackForm | null> {
	const ids = read(token);
	if (!ids) return null;
	const [row] = await asVisitor(
		(tx) =>
			tx.$queryRaw<
				{
					event_title: string;
					guest_name: string;
					rating: number | null;
					comment: string | null;
					asked: boolean;
					open: boolean;
				}[]
			>`SELECT * FROM app.feedback_form(${ids.eventId}::uuid, ${ids.registrationId}::uuid)`,
	);
	if (!row) return null;
	return {
		eventTitle: row.event_title,
		guestName: row.guest_name,
		rating: row.rating,
		comment: row.comment,
		asked: row.asked,
		open: row.open,
	};
}

/**
 * Saves or changes the guest's answer. "closed" when they may no longer
 * answer; "bad-link" when the server didn't sign this link.
 */
export async function saveFeedback(
	token: string,
	answer: FeedbackAnswer,
): Promise<"saved" | "closed" | "bad-link"> {
	const ids = read(token);
	if (!ids) return "bad-link";
	const [row] = await asVisitor(
		(tx) => tx.$queryRaw<{ saved: boolean }[]>`
			SELECT app.save_event_feedback(${ids.eventId}::uuid,
				${ids.registrationId}::uuid, ${answer.rating}::smallint,
				${answer.comment}) AS saved`,
	);
	return row?.saved ? "saved" : "closed";
}
