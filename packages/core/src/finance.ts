/**
 * An event's money, as its Finance section shows it, in minor units.
 *
 * All money settles to MakeMyEvent; the organizer applies to withdraw what
 * they are owed once the event is over (see withdrawalOpensAt). Paid
 * orders are what the organizer earned. An order paid when no place was
 * left (paid_no_place) is the guest's money, owed back to them: never part
 * of the organizer's earnings.
 */

/** Paid orders of one kind, summed: by ticket, and paid or paid with no place. */
export type OrderSums = {
	status: "paid" | "paid_no_place";
	/** Places bought. */
	places: number;
	/** The tickets' prices, times their places. */
	sales: bigint;
	/** What guests paid in all: the price, plus the fee where they pay it. */
	guestPaid: bigint;
	/** Gateway and platform fees, whoever paid them. */
	fees: bigint;
	/** What the organizer is owed. */
	share: bigint;
};

export type FinanceTotals = {
	/** Places sold on paid orders. */
	places: number;
	sales: bigint;
	/** Fees taken out of the organizer's sales, where they absorb them. */
	absorbedFees: bigint;
	earnings: bigint;
	paidOut: bigint;
	/** Earnings not yet paid out. */
	balance: bigint;
	/** Orders paid with no place: their count, and what goes back to guests. */
	toRefund: { orders: number; amount: bigint };
};

/** The summary over every ticket's sums, and what has been paid out. */
export function financeTotals(
	groups: readonly OrderSums[],
	paidOut = 0n,
	noPlaceOrders = 0,
): FinanceTotals {
	let places = 0;
	let sales = 0n;
	let earnings = 0n;
	let refund = 0n;
	for (const g of groups) {
		if (g.status === "paid_no_place") {
			refund += g.guestPaid;
			continue;
		}
		places += g.places;
		sales += g.sales;
		earnings += g.share;
	}
	return {
		places,
		sales,
		absorbedFees: sales - earnings,
		earnings,
		paidOut,
		balance: earnings - paidOut,
		toRefund: { orders: noPlaceOrders, amount: refund },
	};
}

/**
 * How long after the event ends a withdrawal opens: a day for a host who
 * has been paid out before, three for their first. Ticketing platforms wait
 * three days (Eventbrite) to five business days (Humanitix); the longer
 * first wait covers our 48-hour reply to a guest's dispute.
 */
export const WITHDRAWAL_WAIT_HOURS = { returning: 24, first: 72 } as const;

/** When the organizer may apply to withdraw; null for an event with no date. */
export function withdrawalOpensAt(
	event: { startsAt: Date | null; endsAt: Date | null },
	paidOutBefore: boolean,
): Date | null {
	const end = event.endsAt ?? event.startsAt;
	if (!end) return null;
	const hours = paidOutBefore
		? WITHDRAWAL_WAIT_HOURS.returning
		: WITHDRAWAL_WAIT_HOURS.first;
	return new Date(end.getTime() + hours * 3_600_000);
}

/**
 * One event on an organization's Finance page (app.org_finance), in minor
 * units: what it earned the organization, what is paid out, the request
 * waiting, and when withdrawing opens.
 */
export type OrgEventMoney = {
	/** The event's own status: draft, published, completed, cancelled. */
	status: string;
	sales: bigint;
	share: bigint;
	paidOut: bigint;
	/** The amount of the request waiting, 0 for none. */
	requested: bigint;
	opensAt: Date | null;
};

/**
 * Where an event's money stands, as its row says it:
 *   ready      open, with a balance and no request waiting
 *   requested  a request is waiting to be sent
 *   waiting    a balance, but withdrawing hasn't opened yet
 *   held       a balance on a cancelled event, kept while guests are refunded
 *   paid       nothing left: everything earned is paid out
 */
export type OrgEventState = "ready" | "requested" | "waiting" | "held" | "paid";

export function orgEventState(row: OrgEventMoney, now: Date): OrgEventState {
	if (row.requested > 0n) return "requested";
	if (row.share - row.paidOut <= 0n) return "paid";
	if (row.status === "cancelled") return "held";
	if (!row.opensAt || row.opensAt > now) return "waiting";
	return "ready";
}

const STATE_ORDER: Record<OrgEventState, number> = {
	ready: 0,
	requested: 1,
	waiting: 2,
	held: 3,
	paid: 4,
};

/**
 * The rows in the order an organizer needs them: what they can withdraw
 * now, what is on its way, what opens next (soonest first), what is held,
 * then what is settled (latest first).
 */
export function sortOrgEvents<T extends OrgEventMoney>(
	rows: readonly T[],
	now: Date,
): T[] {
	const time = (row: T) => row.opensAt?.getTime() ?? 0;
	return [...rows].sort((a, b) => {
		const byState =
			STATE_ORDER[orgEventState(a, now)] - STATE_ORDER[orgEventState(b, now)];
		if (byState !== 0) return byState;
		return orgEventState(a, now) === "waiting"
			? time(a) - time(b)
			: time(b) - time(a);
	});
}

export type OrgFinanceTotals = {
	sales: bigint;
	/** Fees taken out of the organization's sales, where it absorbs them. */
	fees: bigint;
	paidOut: bigint;
	/** Withdrawable now, with one press, and from how many events. */
	ready: { amount: bigint; events: number };
	/** Requests waiting to be sent. */
	requested: bigint;
	/** Not open yet: how much, and when the next one opens. */
	waiting: { amount: bigint; next: Date | null };
	/** On cancelled events, kept while guests are refunded. */
	held: bigint;
};

export function orgFinanceTotals(
	rows: readonly OrgEventMoney[],
	now: Date,
): OrgFinanceTotals {
	const totals: OrgFinanceTotals = {
		sales: 0n,
		fees: 0n,
		paidOut: 0n,
		ready: { amount: 0n, events: 0 },
		requested: 0n,
		waiting: { amount: 0n, next: null },
		held: 0n,
	};
	for (const row of rows) {
		totals.sales += row.sales;
		totals.fees += row.sales - row.share;
		totals.paidOut += row.paidOut;
		const balance = row.share - row.paidOut;
		switch (orgEventState(row, now)) {
			case "ready":
				totals.ready.amount += balance;
				totals.ready.events += 1;
				break;
			case "requested":
				totals.requested += row.requested;
				break;
			case "waiting":
				totals.waiting.amount += balance;
				if (
					row.opensAt &&
					(!totals.waiting.next || row.opensAt < totals.waiting.next)
				)
					totals.waiting.next = row.opensAt;
				break;
			case "held":
				totals.held += balance;
				break;
			case "paid":
				break;
		}
	}
	return totals;
}
