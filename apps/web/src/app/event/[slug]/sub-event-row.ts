import type { PlacesTaken, PublicSubEvent } from "../../../lib/public-event";
import { formatMoney } from "../../../lib/money.ts";
import { eventState, ticketState } from "./registration-state.ts";

/** How a row says where a sub-event stands, when there is anything to say. */
export type SubEventStatus =
	| { kind: "none" }
	| { kind: "now" }
	| { kind: "few"; left: number }
	| { kind: "full"; waitlist: boolean }
	| { kind: "opens"; at: string }
	| { kind: "closed" }
	| { kind: "ended" }
	| { kind: "cancelled" };

export type SubEventRow = {
	id: string;
	slug: string;
	title: string;
	/** ISO; null for one with no time yet. */
	startsAt: string | null;
	timeZone: string;
	/** The room or place, "Online", and a team size: at most a few words each. */
	details: string[];
	/** "Free", "₹300", "From ₹200"; null with no ticket a visitor can take. */
	price: string | null;
	status: SubEventStatus;
	/** Its poster, as the page's card shows it; the page adds it. */
	poster?: { src: string; alt: string; square: boolean } | null;
};

/** "Few left" from this many places down. */
const FEW = 10;

/**
 * One sub-event's row on its main event's page. Its status follows the
 * same rules its own page uses (eventState, ticketState), so the two never
 * disagree; a status is shown only when it says something (Vercel: no
 * noise). The database decides again when someone registers.
 */
export function subEventRow(
	sub: PublicSubEvent,
	places: PlacesTaken | undefined,
	fallbackZone: string,
	now: Date,
): SubEventRow {
	const taken = places ?? { total: 0, byTicket: {} };
	const open = sub.tickets.filter((t) => !t.inviteOnly && !t.released);
	const state = eventState(sub, now);
	const starts = sub.startsAt ? Date.parse(sub.startsAt) : null;
	const ends = sub.endsAt ? Date.parse(sub.endsAt) : starts;
	const running =
		starts !== null &&
		ends !== null &&
		now.getTime() >= starts &&
		now.getTime() < ends &&
		state.kind !== "cancelled";

	let status: SubEventStatus = { kind: "none" };
	if (state.kind === "cancelled") status = { kind: "cancelled" };
	else if (state.kind === "ended") status = { kind: "ended" };
	else if (running) status = { kind: "now" };
	else if (state.kind === "not_open")
		status = { kind: "opens", at: state.opensAt };
	else if (state.kind === "closed" || state.kind === "paused")
		status = { kind: "closed" };
	else if (state.kind === "open") {
		// Prices are shown whatever payments say: the row only lists.
		const states = open.map((t) =>
			ticketState(
				t,
				sub,
				{ total: taken.total, ticket: taken.byTicket[t.id] ?? 0 },
				true,
				now,
			),
		);
		if (states.length === 0 || states.every((s) => s.kind === "closed"))
			status = { kind: "closed" };
		else if (!states.some((s) => s.kind === "available")) {
			const full = states.filter((s) => s.kind === "full");
			status =
				full.length > 0
					? {
							kind: "full",
							waitlist: full.some((s) => s.kind === "full" && s.waitlist),
						}
					: { kind: "closed" };
		} else {
			const left = placesLeft(sub, open, taken);
			if (left !== null && left <= FEW) status = { kind: "few", left };
		}
	}

	const details: string[] = [];
	const place =
		sub.format === "online"
			? "Online"
			: sub.format === "hybrid" && sub.venueName
				? `${sub.venueName}, and online`
				: sub.venueName;
	if (place) details.push(place);
	const team = open.find((t) => t.booking === "team");
	if (team)
		details.push(
			team.teamMin === team.maxPerPerson
				? `Teams of ${team.teamMin}`
				: `Teams of ${team.teamMin}–${team.maxPerPerson}`,
		);

	return {
		id: sub.id,
		slug: sub.slug,
		title: sub.title,
		startsAt: sub.startsAt,
		timeZone: sub.timeZone ?? fallbackZone,
		details,
		price: priceOf(
			open.map((t) => t.priceMinor),
			sub.currency,
		),
		status,
	};
}

/** Places left across the tickets on sale and the event's own limit; null for no limit. */
function placesLeft(
	sub: PublicSubEvent,
	open: PublicSubEvent["tickets"],
	taken: PlacesTaken,
): number | null {
	const onSale = open.filter((t) => !t.closed);
	const byTickets = onSale.some((t) => t.capacity === null)
		? null
		: onSale.reduce(
				(sum, t) =>
					sum + Math.max(0, (t.capacity ?? 0) - (taken.byTicket[t.id] ?? 0)),
				0,
			);
	const byEvent =
		sub.capacity === null ? null : Math.max(0, sub.capacity - taken.total);
	if (byTickets === null) return byEvent;
	if (byEvent === null) return byTickets;
	return Math.min(byTickets, byEvent);
}

function priceOf(prices: string[], currency: string | null): string | null {
	const unique = [...new Set(prices)];
	if (unique.length === 0) return null;
	const lowest = unique.reduce((a, b) => (BigInt(a) <= BigInt(b) ? a : b));
	const text = lowest === "0" ? "Free" : formatMoney(lowest, currency);
	return unique.length === 1
		? text
		: lowest === "0"
			? "From free"
			: `From ${text}`;
}
