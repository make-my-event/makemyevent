"use server";

import { feedbackAnswer } from "@makemyevent/core/post-event-email";
import { saveFeedback } from "@/lib/feedback";
import { limited } from "@/lib/rate-limit";

export type FeedbackResult = { ok: true } | { ok: false; message: string };

/** Send on the guest's rating page. */
export async function sendFeedback(
	token: string,
	answer: { rating: number; comment: string },
): Promise<FeedbackResult> {
	if (typeof token !== "string")
		return { ok: false, message: "This link doesn't work." };
	const parsed = feedbackAnswer.safeParse(answer);
	if (!parsed.success)
		return {
			ok: false,
			message:
				parsed.error.issues[0]?.message ?? "Choose a number from 1 to 5.",
		};
	const slow = await limited("feedback.save", {});
	if (slow) return { ok: false, message: slow.message };
	const saved = await saveFeedback(token, parsed.data);
	if (saved === "saved") return { ok: true };
	return {
		ok: false,
		message:
			saved === "closed"
				? "Answers for this event have closed."
				: "This link doesn't work.",
	};
}
