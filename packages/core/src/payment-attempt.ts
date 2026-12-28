/**
 * One checkout, as the organizer's payment attempts list says it: whether
 * the guest paid, the payment failed, they left the payment page, or it is
 * still open. From our order (status, and Cashfree's last failed attempt,
 * noted by app.note_failed_attempt), never from anything a browser sent.
 */
export type AttemptKind = "paid" | "failed" | "open" | "ended";

export type AttemptOrder = {
	/** pending, paid, expired or paid_no_place. */
	status: string;
	/** FAILED or USER_DROPPED from Cashfree, SUCCESS once paid, or none. */
	lastAttempt: string | null;
	expiresAt: Date;
	totalMinor: bigint;
	quantity: number;
	refundedPlaces: number;
};

export function attemptState(
	o: AttemptOrder,
	now: Date,
): { kind: AttemptKind; label: string } {
	if (o.status === "paid") {
		if (o.totalMinor === 0n) return { kind: "paid", label: "Free with code" };
		if (o.refundedPlaces >= o.quantity)
			return { kind: "paid", label: "Paid, refunded" };
		return { kind: "paid", label: "Paid" };
	}
	if (o.status === "paid_no_place")
		return { kind: "paid", label: "Paid, no place left" };
	const open = o.status === "pending" && o.expiresAt > now;
	if (o.lastAttempt === "FAILED")
		return { kind: "failed", label: open ? "Failed, can retry" : "Failed" };
	if (o.lastAttempt === "USER_DROPPED")
		return open
			? { kind: "open", label: "Left payment, can retry" }
			: { kind: "ended", label: "Left payment" };
	return open
		? { kind: "open", label: "Paying now" }
		: { kind: "ended", label: "Not completed" };
}
