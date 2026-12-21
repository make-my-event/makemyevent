/**
 * What a refund gives back and costs, in minor units: the same sums the
 * database makes (app.make_refund, 20261221090000_refunds), so the Finance
 * page can show them before anyone presses Refund. The database decides.
 *
 *   full   the guest gets what they paid for those places, fees included;
 *          MakeMyEvent gives back its platform fee, the organizer pays the
 *          rest (the gateway fee Cashfree keeps included).
 *   price  the ticket price only; the fees the guest paid on top are kept.
 *          Only where the guest paid the fees.
 *
 * Fees are for a whole order: k of its q places carry
 * x * (done + k) / q - x * done / q of each amount x, so every place's
 * parts add up to x exactly.
 */

export type RefundKind = "full" | "price";

export type RefundableOrder = {
	feePaidBy: "guest" | "organizer";
	quantity: number;
	/** Places already refunded. */
	refundedPlaces: number;
	totalMinor: bigint;
	gatewayFeeMinor: bigint;
	platformFeeMinor: bigint;
	organizerShareMinor: bigint;
};

export type RefundSums = {
	/** What goes back to the guest. */
	amount: bigint;
	/** What of it comes off the organizer's balance. */
	organizer: bigint;
};

/** k of q places' part of x, `done` places having gone before. */
export function shareOf(x: bigint, done: number, k: number, q: number): bigint {
	if (q < 1 || k < 0 || done < 0 || done + k > q)
		throw new Error("Not a share");
	return (x * BigInt(done + k)) / BigInt(q) - (x * BigInt(done)) / BigInt(q);
}

/** Price only is offered only where the guest paid the fees on top. */
export function refundKinds(
	order: Pick<RefundableOrder, "feePaidBy">,
): RefundKind[] {
	return order.feePaidBy === "guest" ? ["full", "price"] : ["full"];
}

export function refundSums(
	order: RefundableOrder,
	places: number,
	kind: RefundKind,
): RefundSums {
	const q = order.quantity;
	const done = order.refundedPlaces;
	const share = shareOf(order.organizerShareMinor, done, places, q);
	const gateway = shareOf(order.gatewayFeeMinor, done, places, q);
	const platform = shareOf(order.platformFeeMinor, done, places, q);
	if (order.feePaidBy === "guest")
		return kind === "price"
			? { amount: share, organizer: share }
			: { amount: share + gateway + platform, organizer: share + gateway };
	const amount = shareOf(order.totalMinor, done, places, q);
	return { amount, organizer: amount - platform };
}
