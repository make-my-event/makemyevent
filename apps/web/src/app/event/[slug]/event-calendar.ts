import type { CalendarEvent } from "@makemyevent/core";
import type { PublicEvent } from "@/lib/public-event";

/** The first words of the About text, for search results and link previews. */
export function eventSummary(event: PublicEvent): string {
	const words: string[] = [];
	const walk = (node: unknown): void => {
		if (words.join(" ").length > 200 || typeof node !== "object" || !node)
			return;
		const n = node as { type?: string; text?: string; content?: unknown[] };
		if (n.type === "text" && n.text) words.push(n.text);
		for (const child of n.content ?? []) walk(child);
	};
	walk(event.about);
	const text = words.join(" ").replace(/\s+/g, " ").trim();
	return text.length > 160 ? `${text.slice(0, 157).trimEnd()}…` : text;
}

/**
 * The event as Add to calendar gives it: what the public page shows, never
 * an online event's join link. Null without a start date.
 */
export function calendarEventOf(
	event: PublicEvent,
	url: string,
): CalendarEvent | null {
	if (!event.startsAt) return null;
	const inPerson = event.format !== "online";
	const place = inPerson
		? [event.venueName, event.venueAddress].filter(Boolean).join(", ")
		: "";
	return {
		id: event.id,
		title: event.title,
		startsAt: event.startsAt,
		endsAt: event.endsAt,
		url,
		location: place || (event.format === "offline" ? null : "Online"),
		summary: eventSummary(event),
	};
}
