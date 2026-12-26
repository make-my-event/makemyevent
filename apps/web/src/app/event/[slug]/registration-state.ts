/**
 * Whether a guest can register, worked out on the server from the event, its
 * tickets and the places taken, so the Registration card shows the right
 * state from the first paint. The same rules as app.register_self(), which
 * checks them again under a lock when someone actually registers: this only
 * decides what to show.
 */

export type EventState =
	| { kind: "open" }
	| { kind: "draft" }
	| { kind: "cancelled" }
	| { kind: "ended" }
	| { kind: "not_open"; opensAt: string }
	| { kind: "closed" }
	| { kind: "paused" };

export type TicketState =
	/** most: how many one booking may take now (1 without group booking). */
	| { kind: "available"; most: number }
	| { kind: "full"; waitlist: boolean }
	| { kind: "closed" }
	/** Its own dates: not available yet (from, ISO), or no longer. */
	| { kind: "upcoming"; from: string }
	| { kind: "ended" }
	| { kind: "invite_only" }
	/** Paid, but payments aren't set up on this server. */
	| { kind: "paid" };

export type StateFacts = {
	status: "draft" | "published" | "completed" | "cancelled";
	startsAt: string | null;
	endsAt: string | null;
	publishedAt: string | null;
	registrationOpensAt: string | null;
	registrationClosesAt: string | null;
	registrationPaused: boolean;
	capacity: number | null;
};

export type TicketFacts = {
	id: string;
	priceMinor: string;
	capacity: number | null;
	waitlistEnabled: boolean;
	inviteOnly: boolean;
	closed: boolean;
	/** The most one booking may take (a group's limit, a team's largest
	 * size); null or absent for one. */
	maxPerPerson?: number | null;
	/** A team ticket: a leader and named members, teamMin at least. */
	booking?: "one" | "group" | "team";
	teamMin?: number;
	/** Its own dates, ISO; null or absent follows the event's window. */
	availableFrom?: string | null;
	availableUntil?: string | null;
};

const time = (iso: string | null) => (iso ? Date.parse(iso) : null);

export function eventState(event: StateFacts, now: Date): EventState {
	if (event.status === "cancelled") return { kind: "cancelled" };
	if (event.status === "draft") return { kind: "draft" };
	// Marked completed by its organisers: over, whatever the clock says.
	if (event.status === "completed") return { kind: "ended" };
	const at = now.getTime();
	const ends = time(event.endsAt) ?? time(event.startsAt);
	if (ends !== null && at >= ends) return { kind: "ended" };
	const opens = event.registrationOpensAt ?? event.publishedAt;
	if (opens && at < Date.parse(opens))
		return { kind: "not_open", opensAt: opens };
	const closes = time(event.registrationClosesAt) ?? time(event.startsAt);
	if (closes !== null && at >= closes) return { kind: "closed" };
	if (event.registrationPaused) return { kind: "paused" };
	return { kind: "open" };
}

export function ticketState(
	ticket: TicketFacts,
	event: Pick<StateFacts, "capacity">,
	taken: { total: number; ticket: number },
	paymentsOn = false,
	now: Date = new Date(),
): TicketState {
	if (ticket.closed) return { kind: "closed" };
	const at = now.getTime();
	if (ticket.availableFrom && at < Date.parse(ticket.availableFrom))
		return { kind: "upcoming", from: ticket.availableFrom };
	if (ticket.availableUntil && at >= Date.parse(ticket.availableUntil))
		return { kind: "ended" };
	if (ticket.inviteOnly) return { kind: "invite_only" };
	const paid = ticket.priceMinor !== "0";
	if (paid && !paymentsOn) return { kind: "paid" };
	const left = [
		ticket.capacity === null ? null : ticket.capacity - taken.ticket,
		event.capacity === null ? null : event.capacity - taken.total,
	].filter((n): n is number => n !== null);
	const team = ticket.booking === "team";
	// A team needs room for its smallest size; fewer left is full to it.
	const least = team ? (ticket.teamMin ?? 1) : 1;
	if (left.some((n) => n < least))
		// A paid ticket's list is joined free, and the place paid for when
		// it's offered. No list for a team: it waits together or not at all.
		return {
			kind: "full",
			waitlist: ticket.waitlistEnabled && !team,
		};
	// A group never books more than are left.
	return {
		kind: "available",
		most: Math.max(1, Math.min(ticket.maxPerPerson ?? 1, ...left)),
	};
}

/**
 * A ticket that releases the next (Tickets → Who sees it): sold out, its
 * sales closed, or past its own dates. Its own count only; an event that is
 * full is full for every ticket anyway. app.register_self checks the same.
 */
export function releases(
	ticket: Pick<TicketFacts, "capacity" | "closed" | "availableUntil">,
	taken: number,
	now: Date = new Date(),
): boolean {
	if (ticket.closed) return true;
	if (
		ticket.availableUntil &&
		now.getTime() >= Date.parse(ticket.availableUntil)
	)
		return true;
	return ticket.capacity !== null && taken >= ticket.capacity;
}
