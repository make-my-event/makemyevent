import type { EventPhase, OrganizedEvent } from "./types";
import { eventPhase } from "./[event]/event-phase";

/**
 * Which status tab an event belongs to. A draft is a draft whatever its date;
 * otherwise the clock decides. "Today" is the event's own today, in its own
 * zone, so a late-evening event does not slip into tomorrow for an organizer
 * who is travelling. One that is running now counts as today too, even when
 * it began yesterday.
 */
export function phaseOf(event: OrganizedEvent, now: Date): EventPhase {
	return eventPhase(
		{
			published: event.published,
			status: event.status,
			startsAt: event.startsAt ? new Date(event.startsAt) : null,
			endsAt: event.endsAt ? new Date(event.endsAt) : null,
			timeZone: event.timeZone,
		},
		now,
	);
}

/** Matches the search box: the event's name or its code, case ignored. */
function matches(event: OrganizedEvent, query: string): boolean {
	if (!query) return true;
	const needle = query.toLowerCase().replace(/^#/, "");
	return (
		event.title.toLowerCase().includes(needle) ||
		(event.code?.toLowerCase().includes(needle) ?? false)
	);
}

export type OrganizedListing = {
	/** What the search and status filter leave, in display order. */
	shown: readonly OrganizedEvent[];
	/** Per tab, after the search but before the status filter. */
	counts: Record<EventPhase, number>;
	/** Whether the workspace has any events at all, search aside. */
	hasAny: boolean;
};

/**
 * One pass over the workspace's events for everything the list draws. The
 * counts follow the search, so each tab says what clicking it would show.
 */
export function listOrganized(
	events: readonly OrganizedEvent[],
	query: string,
	phase: EventPhase | null,
	now: Date,
): OrganizedListing {
	const counts: Record<EventPhase, number> = {
		today: 0,
		draft: 0,
		upcoming: 0,
		completed: 0,
		cancelled: 0,
	};
	const ahead: OrganizedEvent[] = [];
	const past: OrganizedEvent[] = [];

	for (const event of events) {
		if (!matches(event, query)) continue;
		const own = phaseOf(event, now);
		counts[own] += 1;
		if (phase && own !== phase) continue;
		(own === "completed" || own === "cancelled" ? past : ahead).push(event);
	}

	// What still needs work first, soonest at the top; then what has run,
	// most recent first.
	// Events without a date yet come after those with one, in the order given
	// (newest first).
	const byStart = (a: OrganizedEvent, b: OrganizedEvent) =>
		a.startsAt === b.startsAt
			? 0
			: a.startsAt === null
				? 1
				: b.startsAt === null
					? -1
					: a.startsAt.localeCompare(b.startsAt);
	ahead.sort(byStart);
	past.sort((a, b) => byStart(b, a));

	return { shown: [...ahead, ...past], counts, hasAny: events.length > 0 };
}

/**
 * Sub-events folded under their main event's card, so a fest with 19 doesn't
 * flood the list. One whose main event isn't in this list (another
 * workspace's, or one the reader isn't on) stays a card of its own. In
 * time order, as the Sub-events section lists them.
 */
export function nestSubEvents(
	events: readonly OrganizedEvent[],
): OrganizedEvent[] {
	const ids = new Set(events.map((event) => event.id));
	const under = new Map<string, OrganizedEvent[]>();
	for (const event of events)
		if (event.parentId && ids.has(event.parentId))
			under.set(event.parentId, [...(under.get(event.parentId) ?? []), event]);
	if (under.size === 0) return [...events];
	const byStart = (a: OrganizedEvent, b: OrganizedEvent) =>
		a.startsAt === b.startsAt
			? a.title.localeCompare(b.title)
			: a.startsAt === null
				? 1
				: b.startsAt === null
					? -1
					: a.startsAt.localeCompare(b.startsAt);
	return events
		.filter((event) => !(event.parentId && ids.has(event.parentId)))
		.map((event) => {
			const subs = under.get(event.id);
			return subs ? { ...event, subEvents: subs.sort(byStart) } : event;
		});
}

/** Up to three letters for the artwork placeholder: "AI & Spatial…" → "A&S". */
export function initialsOf(title: string): string {
	return title
		.split(/\s+/)
		.filter((word) => /^[\p{L}\p{N}&]/u.test(word))
		.slice(0, 3)
		.map((word) => word[0])
		.join("")
		.toUpperCase();
}
