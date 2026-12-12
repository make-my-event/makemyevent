import {
	eventState,
	type StateFacts,
	ticketState,
} from "../event/[slug]/registration-state.ts";
import { shortWhen } from "../event/[slug]/when.ts";
import { formatMoney } from "../../lib/money.ts";

/**
 * What an event's card in the directory says about it, from the same rules
 * as the Registration card on its page (registration-state.ts), so the two
 * never disagree: its price, and one word on whether there's a place.
 */

export type CardTicket = {
	priceMinor: string;
	capacity: number | null;
	waitlistEnabled: boolean;
	inviteOnly: boolean;
	closed: boolean;
	/** Confirmed places on this ticket. */
	taken: number;
	/** Its own dates, ISO; absent or null follows the event's window. */
	availableFrom?: string | null;
	availableUntil?: string | null;
};

/**
 * open      places left
 * few       10% or fewer of the places left, or a waiting list
 * full      sold out
 * quiet     not open now: ended, not yet open, closed, invite only
 */
export type Tone = "open" | "few" | "full" | "quiet";
export type Availability = { label: string; tone: Tone };

/** At or under this share of places left, a card says "Few left". */
export const FEW_LEFT = 0.1;

export function availability(
	event: StateFacts,
	tickets: readonly CardTicket[],
	now: Date,
	timeZone: string | null,
): Availability {
	const state = eventState(event, now);
	switch (state.kind) {
		case "cancelled":
			return { label: "Cancelled", tone: "full" };
		case "ended":
			return { label: "Ended", tone: "quiet" };
		case "not_open":
			return {
				label: `Opens ${shortWhen(state.opensAt, timeZone).split(",")[0]}`,
				tone: "quiet",
			};
		case "closed":
		case "paused":
		case "draft":
			return { label: "Registration closed", tone: "quiet" };
	}

	const total = tickets.reduce((sum, t) => sum + t.taken, 0);
	const open = tickets.filter((t) => !t.closed && !t.inviteOnly);
	if (open.length === 0)
		return tickets.some((t) => !t.closed)
			? { label: "Invite only", tone: "quiet" }
			: { label: "Registration closed", tone: "quiet" };

	// Payments are taken as on: a card only says whether places are left.
	const states = open.map((t) =>
		ticketState(
			{ id: "", ...t },
			{ capacity: event.capacity },
			{ total, ticket: t.taken },
			true,
			now,
		),
	);
	const available = open.filter((_, i) => states[i]?.kind === "available");
	if (available.length === 0) {
		if (states.some((s) => s.kind === "full" && s.waitlist))
			return { label: "Waiting list", tone: "few" };
		// Nothing on sale yet, but a ticket still to come (Luma's "Coming Soon").
		if (states.some((s) => s.kind === "upcoming"))
			return { label: "Coming soon", tone: "quiet" };
		if (states.every((s) => s.kind === "ended"))
			return { label: "Registration closed", tone: "quiet" };
		return { label: "Sold out", tone: "full" };
	}

	// Places left, and out of how many, on whichever limit binds first:
	// the event's, or its open tickets' together.
	const limits: { left: number; of: number }[] = [];
	if (event.capacity !== null)
		limits.push({ left: event.capacity - total, of: event.capacity });
	if (available.every((t) => t.capacity !== null)) {
		const of = available.reduce((sum, t) => sum + (t.capacity ?? 0), 0);
		const left = available.reduce(
			(sum, t) => sum + Math.max(0, (t.capacity ?? 0) - t.taken),
			0,
		);
		limits.push({ left, of });
	}
	const binding = limits.sort((a, b) => a.left - b.left)[0];
	if (binding && binding.of > 0 && binding.left <= binding.of * FEW_LEFT)
		return { label: "Few left", tone: "few" };
	return { label: "Open", tone: "open" };
}

/**
 * "Free", "₹500", "From ₹200" or "From free", over the tickets a guest can
 * pick (not closed, not invite-only); every ticket's when none is open, so
 * a sold-out or closed event still shows what it cost. "" with no tickets.
 */
export function priceText(
	tickets: readonly CardTicket[],
	currency: string | null,
): string {
	const open = tickets.filter((t) => !t.closed && !t.inviteOnly);
	const shown = open.length > 0 ? open : tickets;
	const prices = [...new Set(shown.map((t) => t.priceMinor))];
	if (prices.length === 0) return "";
	const lowest = prices.reduce((a, b) => (BigInt(a) <= BigInt(b) ? a : b));
	if (prices.length === 1)
		return lowest === "0" ? "Free" : formatMoney(lowest, currency);
	return lowest === "0" ? "From free" : `From ${formatMoney(lowest, currency)}`;
}
