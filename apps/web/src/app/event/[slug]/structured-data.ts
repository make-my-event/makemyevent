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

/** Another event, named by its page: enough for search to link the two. */
export type EventLink = {
	title: string;
	url: string;
	startsAt?: string | null;
};

const linked = (e: EventLink) => ({
	"@type": "Event",
	name: e.title,
	url: e.url,
	...(e.startsAt ? { startDate: e.startsAt } : {}),
});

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
		/** A main event's sub-events with a time (schema.org subEvent). */
		subEvents?: readonly EventLink[];
		/** A sub-event's main event (schema.org superEvent). */
		superEvent?: EventLink | null;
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
		...(event.subEvents && event.subEvents.length > 0
			? { subEvent: event.subEvents.map(linked) }
			: {}),
		...(event.superEvent ? { superEvent: linked(event.superEvent) } : {}),
	};
	return JSON.stringify(data)
		.replace(/</g, "\\u003c")
		.replace(LINE_SEPARATOR, "\\u2028")
		.replace(PARAGRAPH_SEPARATOR, "\\u2029");
}
