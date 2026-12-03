import { dayIn } from "../../lib/days.ts";

/**
 * The headings the upcoming list is split under, soonest first. Each event
 * sits under exactly one: whatever has started (or starts today) is Today;
 * the rest of the week, to Sunday, is This week; the rest of the month is
 * This month; everything after is Upcoming.
 *
 * Days are the event's own, in its time zone, the same calendar its card's
 * date is written in.
 */
export type DayGroup = "today" | "week" | "month" | "later";

export const DAY_GROUP_LABELS: Record<DayGroup, string> = {
	today: "Today",
	week: "This week",
	month: "This month",
	later: "Upcoming",
};

/** "2026-12-03" plus some days, as a date string. */
function addDays(day: string, days: number): string {
	const at = new Date(`${day}T00:00:00Z`);
	at.setUTCDate(at.getUTCDate() + days);
	return at.toISOString().slice(0, 10);
}

export function dayGroupOf(
	startsAt: string,
	timeZone: string | null,
	now: Date,
): DayGroup {
	const start = new Date(startsAt);
	if (start <= now) return "today";
	const zone = timeZone ?? "UTC";
	const today = dayIn(now, zone);
	const day = dayIn(start, zone);
	if (day <= today) return "today";
	// Weeks run Monday to Sunday; getUTCDay() counts Sunday as 0.
	const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
	const sunday = addDays(today, (7 - weekday) % 7);
	if (day <= sunday) return "week";
	if (day.slice(0, 7) === today.slice(0, 7)) return "month";
	return "later";
}

/**
 * Runs of a list already in start order, one per group, in the order met.
 * A page of results starts wherever the last one ended, so a heading may
 * carry on from the page before.
 */
export function groupByDay<
	T extends { startsAt: string; timeZone: string | null },
>(events: T[], now: Date): { group: DayGroup; events: T[] }[] {
	const runs: { group: DayGroup; events: T[] }[] = [];
	for (const event of events) {
		const group = dayGroupOf(event.startsAt, event.timeZone, now);
		const last = runs.at(-1);
		if (last?.group === group) last.events.push(event);
		else runs.push({ group, events: [event] });
	}
	return runs;
}
