import { asVisitor } from "@/lib/db";

/** What app.application_view returns: the review side of a registration. */
export type ApplicationView = {
	status: string;
	ticketName: string;
	/** The ticket's price in paise, as JSON gives it (a number). */
	priceMinor: number;
	needsApproval: boolean;
	approved: boolean;
	/** The host's reason, when rejected and they gave one. */
	reason: string | null;
	/** Rejected, and allowed to change their answers and apply again. */
	resubmit: boolean;
	eventOpen: boolean;
	ticketId: string;
	name: string;
	email: string;
	timeZone: string | null;
	/** Only while they may apply again: the event's live questions. */
	questions: unknown[] | null;
	answers: Record<string, { value: unknown; otherText: string | null }> | null;
};

export async function applicationView(
	registrationId: string,
	eventId: string,
): Promise<ApplicationView | null> {
	const rows = await asVisitor(
		(tx) =>
			tx.$queryRaw<{ v: ApplicationView | null }[]>`
			SELECT app.application_view(${registrationId}::uuid, ${eventId}::uuid) AS v`,
	);
	return rows[0]?.v ?? null;
}
