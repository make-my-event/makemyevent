import { formatRupees, rupeesToMinor } from "./fees.ts";

/**
 * How a guest the team added on a paid ticket paid: a free place, or money
 * the organizer took directly, outside MakeMyEvent. The database holds the
 * same list and rules (20261205090000_offline_payment).
 */
export const PAID_HOW = [
	"complimentary",
	"cash",
	"upi",
	"bank_transfer",
	"other",
] as const;

export type PaidHow = (typeof PAID_HOW)[number];

export const PAID_HOW_LABELS: Record<PaidHow, string> = {
	complimentary: "Complimentary",
	cash: "Cash",
	upi: "UPI to you",
	bank_transfer: "Bank transfer",
	other: "Other",
};

/** The most one guest's place can have cost: a ticket's highest price. */
const AMOUNT_MAX_MINOR = 100_000_000n;

/** As sent from the form: the choice, and the amount as typed in rupees. */
export type OfflinePaymentInput = { how: string; amount: string };

export type OfflinePayment = { how: PaidHow; amountMinor: bigint | null };

/** The choice and amount checked, or what to fix. */
export function readOfflinePayment(
	input: OfflinePaymentInput,
): { ok: true; value: OfflinePayment } | { ok: false; message: string } {
	const how = PAID_HOW.find((h) => h === input.how);
	if (!how) return { ok: false, message: "Choose how they paid." };
	if (how === "complimentary")
		return { ok: true, value: { how, amountMinor: null } };
	const amountMinor = rupeesToMinor(input.amount);
	if (
		amountMinor === null ||
		amountMinor < 1n ||
		amountMinor > AMOUNT_MAX_MINOR
	)
		return {
			ok: false,
			message: "Enter what they paid you, from ₹1 to ₹10,00,000.",
		};
	return { ok: true, value: { how, amountMinor } };
}

/** "Complimentary", "Paid ₹500 · Cash", or "Payment not recorded". */
export function offlinePaymentText(
	how: string | null,
	amountMinor: bigint | null,
): string {
	const known = PAID_HOW.find((h) => h === how);
	if (!known) return "Payment not recorded";
	if (known === "complimentary" || amountMinor === null)
		return PAID_HOW_LABELS.complimentary;
	return `Paid ${formatRupees(amountMinor)} · ${PAID_HOW_LABELS[known]}`;
}

/**
 * What Guests and its export say about a guest's payment: only for a guest
 * the team added on a paid ticket (or one who has a payment recorded).
 * Null for everyone else, whose money, if any, went through checkout.
 */
export function guestPaymentText(guest: {
	source: string;
	priceMinor: bigint;
	paidHow: string | null;
	paidAmountMinor: bigint | null;
}): string | null {
	if (guest.source !== "invite" && guest.source !== "bulk") return null;
	if (guest.priceMinor <= 0n && guest.paidHow === null) return null;
	return offlinePaymentText(guest.paidHow, guest.paidAmountMinor);
}
