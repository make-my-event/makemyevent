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
	| { kind: "available" }
	| { kind: "full"; waitlist: boolean }
	| { kind: "closed" }
	| { kind: "invite_only" }
	/** Paid, but payments aren't set up on this server. */
	| { kind: "paid" };

export type StateFacts = {
	status: "draft" | "published" | "cancelled";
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
};

const time = (iso: string | null) => (iso ? Date.parse(iso) : null);

export function eventState(event: StateFacts, now: Date): EventState {
	if (event.status === "cancelled") return { kind: "cancelled" };
	if (event.status === "draft") return { kind: "draft" };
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
): TicketState {
	if (ticket.closed) return { kind: "closed" };
	if (ticket.inviteOnly) return { kind: "invite_only" };
	const paid = ticket.priceMinor !== "0";
	if (paid && !paymentsOn) return { kind: "paid" };
	const left = [
		ticket.capacity === null ? null : ticket.capacity - taken.ticket,
		event.capacity === null ? null : event.capacity - taken.total,
	].filter((n): n is number => n !== null);
	if (left.some((n) => n <= 0))
		// A paid ticket has no waiting list: a place would need paying for.
		return { kind: "full", waitlist: ticket.waitlistEnabled && !paid };
	return { kind: "available" };
}
