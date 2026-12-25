import "server-only";
import type { Tx } from "@makemyevent/db";
import { env } from "@/lib/env";
import { signFeedback } from "@/lib/feedback-token";
import { masterKey } from "@/lib/pass-token";

/**
 * The signed-in guest's tickets they may still rate, by registration, read
 * through app.my_feedback_asks() (only for the person the transaction runs
 * as). Each with the signed link their thank-you email holds.
 */
export type MyFeedback = { href: string; rated: boolean };

export async function myFeedback(tx: Tx): Promise<Map<string, MyFeedback>> {
	const master = masterKey();
	const out = new Map<string, MyFeedback>();
	if (!master) return out;
	const rows = await tx.$queryRaw<
		{ registration_id: string; event_id: string; rated: boolean }[]
	>`SELECT registration_id, event_id, rated FROM app.my_feedback_asks()`;
	for (const row of rows)
		out.set(row.registration_id, {
			href: `${env.appUrl}/f/${signFeedback(master, row.event_id, row.registration_id)}`,
			rated: row.rated,
		});
	return out;
}
