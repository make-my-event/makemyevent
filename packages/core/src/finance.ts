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
