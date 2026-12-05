import { z } from "zod";
import {
	type FeePaidBy,
	PAID_PRICE_MAX_MINOR,
	PAID_PRICE_MIN_MINOR,
	rupeesToMinor,
} from "./fees.ts";

/**
 * A ticket's settings as the Tickets section edits them, checked the same
 * way in the browser and on the server. The database holds the same rules
 * (the tickets migration) for any write that gets past these.
 */

export const TICKET_NAME_MAX = 80;
export const TICKET_DESCRIPTION_MAX = 500;
/** Group booking: more in one booking than anyone sensibly books at once. */
export const PER_PERSON_MAX = 50;
/** Group booking, as it starts when switched on. */
export const PER_BOOKING_DEFAULT = 10;
/** A team ticket, as it starts: 2 to 4, as hackathons commonly run. */
export const TEAM_MIN_DEFAULT = 2;
export const TEAM_MAX_DEFAULT = 4;

/**
 * How a ticket is booked:
 *   one    one place a booking
 *   group  one buyer, several places, all passes to them (a concert)
 *   team   a named team, each member with their own name, email and pass
 *          (a hackathon); between a smallest and largest size
 */
export const BOOKINGS = ["one", "group", "team"] as const;
export type Booking = (typeof BOOKINGS)[number];

/** The stored column as a Booking; anything else reads as one place. */
export function bookingOf(stored: string): Booking {
	return (BOOKINGS as readonly string[]).includes(stored)
		? (stored as Booking)
		: "one";
}

/** As the form sends it: switches, and the numbers beside them as typed. */
export const ticketInput = z.object({
	name: z.string(),
	description: z.string(),
	capped: z.boolean(),
	capacity: z.string(),
	booking: z.enum(BOOKINGS),
	/** Group: a most per booking; off, up to the places left (at most 50). */
	limitPerPerson: z.boolean(),
	maxPerPerson: z.string(),
	/** Team: smallest and largest, the leader counted. */
	teamMin: z.string(),
	teamMax: z.string(),
	inviteOnly: z.boolean(),
	multiDay: z.boolean(),
	/** The days it admits, "2026-12-10", or empty for every day. */
	days: z.array(z.string()).max(400),
	transferable: z.boolean(),
	waitlist: z.boolean(),
	/** Paid: the price in rupees as typed, and whether the guest pays the fee. */
	paid: z.boolean(),
	price: z.string().max(20),
	feeOnGuest: z.boolean(),
});
export type TicketInput = z.infer<typeof ticketInput>;

export type TicketField =
	| "name"
	| "description"
	| "capacity"
	| "maxPerPerson"
	| "teamMin"
	| "teamMax"
	| "days"
	| "price";

export type TicketValues = {
	name: string;
	description: string;
	/** Null: shares the event's places. */
	capacity: number | null;
	booking: Booking;
	/** Group: the most per booking; null is up to the places left. */
	maxPerPerson: number | null;
	teamMin: number | null;
	teamMax: number | null;
	inviteOnly: boolean;
	multiDay: boolean;
	days: string[];
	transferable: boolean;
	waitlistEnabled: boolean;
	/** In paise; 0 is free. */
	priceMinor: bigint;
	feePaidBy: FeePaidBy;
};

type Checked =
	| { ok: true; values: TicketValues }
	| { ok: false; field: TicketField; message: string };

function whole(text: string): number | null {
	const t = text.trim();
	return /^\d{1,9}$/.test(t) ? Number(t) : null;
}

/**
 * Turns the form into what is stored, or says which field is wrong.
 *
 * `eventCapacity` is the event's own limit (null: none). `eventDays` are the
 * days it runs, when more than one. `sold` is how many hold this ticket now:
 * its limit can go down to that, not below.
 */
export function checkTicket(
	input: TicketInput,
	context: {
		eventCapacity: number | null;
		eventDays: readonly string[];
		sold: number;
	},
): Checked {
	const fail = (field: TicketField, message: string): Checked => ({
		ok: false,
		field,
		message,
	});
	const name = input.name.trim().replace(/\s+/g, " ");
	if (!name) return fail("name", "Give the ticket a name.");
	if (name.length > TICKET_NAME_MAX)
		return fail("name", `Keep the name under ${TICKET_NAME_MAX} characters.`);
	const description = input.description.trim();
	if (description.length > TICKET_DESCRIPTION_MAX)
		return fail(
			"description",
			`Keep it under ${TICKET_DESCRIPTION_MAX} characters.`,
		);

	let capacity: number | null = null;
	if (input.capped) {
		capacity = whole(input.capacity);
		if (capacity === null || capacity < 1)
			return fail("capacity", "Enter how many places, 1 or more.");
		if (context.eventCapacity !== null && capacity > context.eventCapacity)
			return fail(
				"capacity",
				`The whole event has ${context.eventCapacity} places, so a ticket can have up to ${context.eventCapacity}.`,
			);
		if (capacity < context.sold)
			return fail(
				"capacity",
				`${context.sold} people already hold this ticket, so it needs at least ${context.sold} places.`,
			);
	}

	// The most one booking can hold: the ticket's places, else the event's,
	// and never more than PER_PERSON_MAX.
	const most = Math.min(
		PER_PERSON_MAX,
		capacity ?? context.eventCapacity ?? PER_PERSON_MAX,
	);
	let maxPerPerson: number | null = null;
	let teamMin: number | null = null;
	let teamMax: number | null = null;
	if (input.booking === "group") {
		// At least two, or it isn't a group.
		if (most < 2)
			return fail("maxPerPerson", "A group needs at least 2 places.");
		if (input.limitPerPerson) {
			maxPerPerson = whole(input.maxPerPerson);
			if (maxPerPerson === null || maxPerPerson < 2 || maxPerPerson > most)
				return fail("maxPerPerson", `Enter a number from 2 to ${most}.`);
		}
	} else if (input.booking === "team") {
		if (most < 2) return fail("teamMax", "A team needs at least 2 places.");
		teamMax = whole(input.teamMax);
		if (teamMax === null || teamMax < 2 || teamMax > most)
			return fail("teamMax", `Enter a number from 2 to ${most}.`);
		teamMin = whole(input.teamMin);
		if (teamMin === null || teamMin < 1 || teamMin > teamMax)
			return fail("teamMin", `Enter a number from 1 to ${teamMax}.`);
	}

	let priceMinor = 0n;
	if (input.paid) {
		const typed = rupeesToMinor(input.price);
		if (
			typed === null ||
			typed < PAID_PRICE_MIN_MINOR ||
			typed > PAID_PRICE_MAX_MINOR
		)
			return fail("price", "Enter a price from ₹10 to ₹10,00,000.");
		priceMinor = typed;
	}

	const known = new Set(context.eventDays);
	const days = [...new Set(input.days)].sort();
	if (input.multiDay && days.some((day) => !known.has(day)))
		return fail("days", "Choose from the event's days.");

	return {
		ok: true,
		values: {
			name,
			description,
			capacity,
			booking: input.booking,
			maxPerPerson,
			teamMin,
			teamMax,
			inviteOnly: input.inviteOnly,
			multiDay: input.multiDay,
			// Every day is the same as none chosen: stored as none.
			days:
				input.multiDay && days.length < context.eventDays.length ? days : [],
			transferable: input.transferable,
			waitlistEnabled: input.waitlist,
			priceMinor,
			feePaidBy: input.feeOnGuest ? "guest" : "organizer",
		},
	};
}

export type TicketStatus = "on_sale" | "sold_out" | "closed";

/**
 * Where a ticket stands for someone registering: closed by the host, out of
 * places (its own, or the event's), or on sale.
 */
export function ticketStatus(
	ticket: {
		closedAt: Date | string | null;
		capacity: number | null;
		registered: number;
	},
	event: { capacity: number | null; registered: number },
): TicketStatus {
	if (ticket.closedAt) return "closed";
	if (ticket.capacity !== null && ticket.registered >= ticket.capacity)
		return "sold_out";
	if (event.capacity !== null && event.registered >= event.capacity)
		return "sold_out";
	return "on_sale";
}
