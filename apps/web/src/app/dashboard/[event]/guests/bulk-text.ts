/**
 * What the selection bar says after a bulk action: one sentence of what
 * happened, then what was left and why. Pure, so it is tested on its own.
 */

function guests(n: number) {
	return `${n} ${n === 1 ? "guest" : "guests"}`;
}

function names(list: { name: string; reason: string }[]) {
	const shown = list.slice(0, 3).map((f) => `${f.name} (${f.reason})`);
	const more = list.length - shown.length;
	return more > 0 ? `${shown.join(", ")} and ${more} more` : shown.join(", ");
}

export type PlaceOutcome = {
	done: number;
	paid: number;
	already: number;
	failed: { name: string; reason: string }[];
	unemailed: number;
};

/** After Cancel places or Give places. */
export function placesText(
	action: "cancel" | "give",
	o: PlaceOutcome,
): { tone: "ok" | "error"; text: string } {
	const parts: string[] = [];
	if (o.done > 0)
		parts.push(
			action === "cancel"
				? `Cancelled ${guests(o.done)}.`
				: `Gave ${guests(o.done)} a place.`,
		);
	if (o.paid > 0)
		parts.push(
			`${o.paid === 1 ? "1 paid guest was" : `${o.paid} paid guests were`} left as they are: refund them on Finance.`,
		);
	if (o.already > 0)
		parts.push(
			action === "cancel"
				? `${guests(o.already)} already cancelled.`
				: `${guests(o.already)} already had a place.`,
		);
	if (o.unemailed > 0)
		parts.push(
			`${o.unemailed === 1 ? "1 email" : `${o.unemailed} emails`} didn't send.`,
		);
	if (o.failed.length > 0) parts.push(`Not changed: ${names(o.failed)}.`);
	if (parts.length === 0) parts.push("Nothing to change.");
	const tone =
		o.failed.length > 0 || o.unemailed > 0 || (o.done === 0 && o.paid > 0)
			? "error"
			: "ok";
	return { tone, text: parts.join(" ") };
}

export type ReviewOutcome = {
	done: number;
	skipped: number;
	failed: { name: string; reason: string }[];
	unemailed: number;
};

/** After Accept or Reject on picked applications. */
export function reviewText(
	accept: boolean,
	o: ReviewOutcome,
): { tone: "ok" | "error"; text: string } {
	const parts: string[] = [];
	if (o.done > 0)
		parts.push(`${accept ? "Accepted" : "Rejected"} ${guests(o.done)}.`);
	if (o.skipped > 0)
		parts.push(
			`${o.skipped === 1 ? "1 guest wasn't" : `${o.skipped} guests weren't`} waiting for approval.`,
		);
	if (o.unemailed > 0)
		parts.push(
			`${o.unemailed === 1 ? "1 email" : `${o.unemailed} emails`} didn't send.`,
		);
	if (o.failed.length > 0) parts.push(`Not changed: ${names(o.failed)}.`);
	if (parts.length === 0) parts.push("Nothing to change.");
	return {
		tone:
			o.failed.length > 0 || o.unemailed > 0 || o.done === 0 ? "error" : "ok",
		text: parts.join(" "),
	};
}

export type PassOutcome = {
	sent: number;
	skipped: { name: string; reason: string }[];
	failed: { name: string; reason: string }[];
};

/** After Resend passes, over every batch sent. */
export function passesText(o: PassOutcome): {
	tone: "ok" | "error";
	text: string;
} {
	const parts: string[] = [];
	if (o.sent > 0)
		parts.push(`Emailed ${o.sent === 1 ? "1 pass" : `${o.sent} passes`}.`);
	if (o.skipped.length > 0) parts.push(`Skipped: ${names(o.skipped)}.`);
	if (o.failed.length > 0) parts.push(`Not sent: ${names(o.failed)}.`);
	if (parts.length === 0) parts.push("No passes to send.");
	return {
		tone: o.failed.length > 0 || o.sent === 0 ? "error" : "ok",
		text: parts.join(" "),
	};
}

export type Arrival = "now" | "15" | "60" | "pick";

/**
 * Where today falls against the event's days (dates on its own clock):
 * during them, or with no dates, the quick choices; after them, a late
 * check-in on one of its days; before them, check-in is simply now.
 * `days` are the dates an arrival may be picked on: the event's days so
 * far, latest last.
 */
export function arrivalPlan(
	today: string,
	dates: { first: string; last: string } | null,
): { when: "live" | "before" | "after"; days: string[] } {
	if (!dates) return { when: "live", days: [today] };
	if (today < dates.first) return { when: "before", days: [] };
	const days: string[] = [];
	const end = today < dates.last ? today : dates.last;
	// A year at most, as the database's own event days.
	for (
		let d = new Date(`${dates.first}T00:00:00Z`);
		days.length < 367;
		d = new Date(d.getTime() + 86_400_000)
	) {
		const date = d.toISOString().slice(0, 10);
		if (date > end) break;
		days.push(date);
	}
	return { when: today > dates.last ? "after" : "live", days };
}

/** "Sat, Dec 14" for a date. */
export function dayLabel(date: string): string {
	return new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", {
		weekday: "short",
		month: "short",
		day: "numeric",
		timeZone: "UTC",
	});
}

/**
 * The arrival time Check in sends: null for now, or an earlier moment.
 * "pick" reads a day and a time (HH:MM) on the event's clock, turned into
 * an instant by `toInstant`; a time still to come, or none, is an error,
 * said in the words shown under the choices.
 */
export function arrivalTime(
	choice: Arrival,
	picked: { day: string; time: string },
	now: Date,
	today: string,
	toInstant: (day: string, time: string) => Date | null,
	/** The days an arrival may be on (arrivalPlan); any, if not given. */
	days?: string[],
): { at: Date | null; hint: string; error: boolean } {
	if (choice === "now")
		return { at: null, hint: "Recorded as arriving now.", error: false };
	if (choice !== "pick") {
		const minutes = Number(choice);
		return {
			at: new Date(now.getTime() - minutes * 60_000),
			hint:
				minutes === 60
					? "Recorded as arriving an hour ago."
					: `Recorded as arriving ${minutes} minutes ago.`,
			error: false,
		};
	}
	const at = /^\d{2}:\d{2}$/.test(picked.time)
		? toInstant(picked.day, picked.time)
		: null;
	if (!at)
		return { at: null, hint: "Choose the time they arrived.", error: true };
	if (days && !days.includes(picked.day))
		return {
			at: null,
			hint:
				days.length === 1
					? `Choose a time on ${dayLabel(days[0] ?? picked.day)}, the day of the event.`
					: `Choose a time from ${dayLabel(days[0] ?? picked.day)} to ${dayLabel(days.at(-1) ?? picked.day)}, the days of the event.`,
			error: true,
		};
	if (at.getTime() > now.getTime())
		return {
			at: null,
			hint: "That time hasn't come yet. Choose a time before now.",
			error: true,
		};
	return {
		at,
		hint:
			picked.day === today
				? `Recorded as arriving at ${picked.time} today.`
				: `Recorded as arriving ${dayLabel(picked.day)} at ${picked.time}.`,
		error: false,
	};
}
