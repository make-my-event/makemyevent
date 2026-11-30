/**
 * schema.org Event data for search engines, from the public shape only, so
 * an online event's join link is never in it: guests get that after they
 * register.
 */

export type EventFacts = {
	slug: string;
	title: string;
	startsAt: string;
	endsAt: string | null;
	format: "offline" | "online" | "hybrid";
	venueName: string | null;
	venueAddress: string | null;
	/** The page's full address. */
	url: string;
};

/** Valid in JSON, but ends a line in older script parsers. */
const LINE_SEPARATOR = new RegExp(String.fromCharCode(0x2028), "g");
const PARAGRAPH_SEPARATOR = new RegExp(String.fromCharCode(0x2029), "g");

/**
 * schema.org Event, as a string safe inside a <script> element: every "<"
 * is escaped, so no text an organizer typed can close the element.
 */
export function eventJsonLd(
	event: EventFacts & {
		image: string | null;
		cancelled: boolean;
		organizer: string | null;
	},
): string {
	const data: Record<string, unknown> = {
		"@context": "https://schema.org",
		"@type": "Event",
		name: event.title,
		url: event.url,
		startDate: event.startsAt,
		...(event.endsAt ? { endDate: event.endsAt } : {}),
		eventStatus: event.cancelled
			? "https://schema.org/EventCancelled"
			: "https://schema.org/EventScheduled",
		eventAttendanceMode:
			event.format === "online"
				? "https://schema.org/OnlineEventAttendanceMode"
				: event.format === "hybrid"
					? "https://schema.org/MixedEventAttendanceMode"
					: "https://schema.org/OfflineEventAttendanceMode",
		location:
			event.format === "online"
				? { "@type": "VirtualLocation", url: event.url }
				: {
						"@type": "Place",
						name: event.venueName ?? "",
						address: event.venueAddress ?? "",
					},
		...(event.image ? { image: [event.image] } : {}),
		...(event.organizer
			? { organizer: { "@type": "Person", name: event.organizer } }
			: {}),
	};
	return JSON.stringify(data)
		.replace(/</g, "\\u003c")
		.replace(LINE_SEPARATOR, "\\u2028")
		.replace(PARAGRAPH_SEPARATOR, "\\u2029");
}
