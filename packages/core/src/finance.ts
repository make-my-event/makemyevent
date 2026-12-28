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
	/** What the organizer was owed when the orders were paid. */
	share: bigint;
	/**
	 * The part of the share left after refunds that Cashfree has paid out to
	 * us (settled orders): available. The rest is still processing.
	 */
	settledShare: bigint;
	/** Refunds: what went back to guests, and what of it the organizer paid. */
	refunded?: bigint;
	refundCost?: bigint;
};

export type FinanceTotals = {
	/** Places sold on paid orders. */
	places: number;
	sales: bigint;
	/** Fees taken out of the organizer's sales, where they absorb them. */
	absorbedFees: bigint;
	/** Back to guests on paid orders, and what of that came from earnings. */
	refunds: { amount: bigint; cost: bigint };
	/** Sales less absorbed fees and the refunds' cost. */
	earnings: bigint;
	paidOut: bigint;
	/** Earnings not yet paid out: processing plus available. */
	balance: bigint;
	/** Earnings Cashfree hasn't paid out to us yet. */
	processing: bigint;
	/** Settled earnings not yet paid out: all a withdrawal can take. */
	available: bigint;
	/**
	 * Orders paid with no place not yet wholly refunded: their count, and
	 * what is still to go back to guests.
	 */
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
	let share = 0n;
	let refunded = 0n;
	let cost = 0n;
	let settledShare = 0n;
	let refund = 0n;
	for (const g of groups) {
		if (g.status === "paid_no_place") {
			refund += g.guestPaid - (g.refunded ?? 0n);
			continue;
		}
		places += g.places;
		sales += g.sales;
		share += g.share;
		refunded += g.refunded ?? 0n;
		cost += g.refundCost ?? 0n;
		settledShare += g.settledShare;
	}
	const earnings = share - cost;
	// A refund of an order Cashfree hasn't settled comes out of processing
	// first: what is settled never counts for more than all there is.
	const settled = settledShare < earnings ? settledShare : earnings;
	// Payouts made before settlements were tracked can exceed what has
	// settled: processing is never more than what is still owed.
	const balance = earnings - paidOut;
	const unsettled = earnings - settled;
	const processing =
		balance <= 0n ? 0n : unsettled < balance ? unsettled : balance;
	const available = balance - processing;
	return {
		places,
		sales,
		absorbedFees: sales - share,
		refunds: { amount: refunded, cost },
		earnings,
		paidOut,
		balance,
		processing,
		available: available > 0n ? available : 0n,
		toRefund: { orders: noPlaceOrders, amount: refund },
	};
}

export type SplitPart = {
	key: "paid_out" | "available" | "processing" | "refunded" | "fees";
	label: string;
	amount: bigint;
};

/**
 * Where the ticket sales went, as parts that add up to them: paid out,
 * available, processing, refunded (what refunds took from the organizer)
 * and the fees they absorbed. Only parts above zero. Null when there are no
 * sales, or when more was paid out than earned (payouts from before
 * settlements were tracked), since then the parts can't add up.
 */
export function salesSplit(t: FinanceTotals): SplitPart[] | null {
	if (t.sales <= 0n || t.balance < 0n) return null;
	const parts: SplitPart[] = [
		{ key: "paid_out", label: "Paid out", amount: t.paidOut },
		{ key: "available", label: "Available", amount: t.available },
		{ key: "processing", label: "Processing", amount: t.processing },
		{ key: "refunded", label: "Refunded", amount: t.refunds.cost },
		{ key: "fees", label: "Fees you absorbed", amount: t.absorbedFees },
	];
	const sum = parts.reduce((all, p) => all + p.amount, 0n);
	if (sum !== t.sales) return null;
	return parts.filter((p) => p.amount > 0n);
}

/** A part's share of the whole, to one decimal: 1250n of 5000n → 25. */
export function percentOf(part: bigint, whole: bigint): number {
	if (whole <= 0n) return 0;
	return Number((part * 1000n) / whole) / 10;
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
	/** The part of the share Cashfree has paid out to us: available. */
	settled: bigint;
	paidOut: bigint;
	/** The amount of the request waiting, 0 for none. */
	requested: bigint;
	opensAt: Date | null;
};

/**
 * Where an event's money stands, as its row says it:
 *   ready       open, with money available and no request waiting
 *   requested   a request is waiting to be sent
 *   waiting     a balance, but withdrawing hasn't opened yet
 *   processing  open, but Cashfree hasn't paid the balance out to us yet
 *   held       a balance on a cancelled event, kept while guests are refunded
 *   paid       nothing left: everything earned is paid out
 */
export type OrgEventState =
	| "ready"
	| "requested"
	| "waiting"
	| "processing"
	| "held"
	| "paid";

export function orgEventState(row: OrgEventMoney, now: Date): OrgEventState {
	if (row.requested > 0n) return "requested";
	if (row.share - row.paidOut <= 0n) return "paid";
	if (row.status === "cancelled") return "held";
	if (!row.opensAt || row.opensAt > now) return "waiting";
	if (row.settled - row.paidOut <= 0n) return "processing";
	return "ready";
}

const STATE_ORDER: Record<OrgEventState, number> = {
	ready: 0,
	requested: 1,
	waiting: 2,
	processing: 3,
	held: 4,
	paid: 5,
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
	/**
	 * Open to withdraw, but Cashfree hasn't paid it out to us yet: it
	 * becomes ready as it settles.
	 */
	processing: bigint;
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
		processing: 0n,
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
				totals.ready.amount += row.settled - row.paidOut;
				totals.ready.events += 1;
				totals.processing += row.share - row.settled;
				break;
			case "processing":
				totals.processing += balance;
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
