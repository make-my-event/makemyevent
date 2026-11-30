/**
 * What an event still needs before it can be published: the same rules the
 * database keeps (events_public_is_complete, events_public_has_link, and no
 * file question), said as things to do, each with the section to do it in.
 * An empty list means Publish can go ahead.
 */

export type PublishNeed = {
	/** Stable, for keys and tests. */
	key: "dates" | "zone" | "venue" | "link" | "file";
	text: string;
	/** The section of the event's dashboard where it is fixed. */
	section: "edit" | "form-builder";
};

export type PublishFacts = {
	startsAt: Date | null;
	endsAt: Date | null;
	timeZone: string | null;
	format: string;
	venueName: string | null;
	onlineUrl: string | null;
	/** Live file questions on the form. */
	fileQuestions: number;
};

export function publishNeeds(event: PublishFacts): PublishNeed[] {
	const needs: PublishNeed[] = [];
	if (!event.startsAt || !event.endsAt)
		needs.push({
			key: "dates",
			text: "Set when it starts and ends",
			section: "edit",
		});
	if (!event.timeZone)
		needs.push({ key: "zone", text: "Choose its time zone", section: "edit" });
	if (event.format !== "online" && !event.venueName?.trim())
		needs.push({ key: "venue", text: "Add the venue", section: "edit" });
	if (event.format !== "offline" && !event.onlineUrl)
		needs.push({
			key: "link",
			text: "Add the link online guests join by",
			section: "edit",
		});
	if (event.fileQuestions > 0)
		needs.push({
			key: "file",
			text:
				event.fileQuestions === 1
					? "Remove the file upload question: uploads aren't ready yet"
					: "Remove the file upload questions: uploads aren't ready yet",
			section: "form-builder",
		});
	return needs;
}
