/**
 * Where an organizer's money is sent: a bank account or a UPI ID, with
 * the account holder's name (the PAN is billing details', billing.ts).
 * Checked here for shape; the account number and UPI ID are then encrypted by the web app before
 * they are stored (apps/web lib/payout-crypto.ts), and screens show only
 * the hints made here.
 *
 * Formats:
 *   IFSC   4 letters, a 0, 6 letters or digits (RBI): HDFC0001234
 *   PAN    5 letters, 4 digits, 1 letter (Income Tax Dept): ABCDE1234F
 *   UPI    name@handle (NPCI virtual payment address)
 *   bank   9 to 18 digits, the range Indian banks issue
 */

export const PAYOUT_METHODS = ["bank", "upi"] as const;
export type PayoutMethod = (typeof PAYOUT_METHODS)[number];

export const IFSC_PATTERN = /^[A-Z]{4}0[A-Z0-9]{6}$/;
export const PAN_PATTERN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const UPI_PATTERN = /^[a-z0-9._-]{2,256}@[a-z][a-z0-9]{1,63}$/;
const ACCOUNT_PATTERN = /^[0-9]{9,18}$/;

/** As sent from the form. */
export type PayoutInput = {
	method: string;
	holderName: string;
	accountNumber: string;
	confirmAccountNumber: string;
	ifsc: string;
	upiId: string;
};

export type PayoutDestination =
	| { method: "bank"; holderName: string; accountNumber: string; ifsc: string }
	| { method: "upi"; holderName: string; upiId: string };

export type PayoutField = keyof PayoutInput;

/** Spaces and dashes people type inside numbers, gone. */
const squeeze = (text: string) => text.replace(/[\s-]/g, "");

/** The destination alone, checked: for a withdrawal sent somewhere else. */
export function readDestination(
	input: PayoutInput,
):
	| { ok: true; value: PayoutDestination }
	| { ok: false; field: PayoutField; message: string } {
	const holderName = input.holderName.trim().replace(/\s+/g, " ");
	if (holderName.length < 1 || holderName.length > 120)
		return {
			ok: false,
			field: "holderName",
			message: "Enter the name on the account, as the bank has it.",
		};
	if (input.method === "upi") {
		const upiId = input.upiId.trim().toLowerCase();
		if (!UPI_PATTERN.test(upiId))
			return {
				ok: false,
				field: "upiId",
				message: "Enter a UPI ID like name@okhdfcbank.",
			};
		return { ok: true, value: { method: "upi", holderName, upiId } };
	}
	if (input.method !== "bank")
		return {
			ok: false,
			field: "method",
			message: "Choose bank account or UPI.",
		};
	const accountNumber = squeeze(input.accountNumber);
	if (!ACCOUNT_PATTERN.test(accountNumber))
		return {
			ok: false,
			field: "accountNumber",
			message: "Enter the account number: 9 to 18 digits.",
		};
	if (squeeze(input.confirmAccountNumber) !== accountNumber)
		return {
			ok: false,
			field: "confirmAccountNumber",
			message: "The two account numbers don't match.",
		};
	const ifsc = squeeze(input.ifsc).toUpperCase();
	if (!IFSC_PATTERN.test(ifsc))
		return {
			ok: false,
			field: "ifsc",
			message: "Enter the 11-character IFSC, like HDFC0001234.",
		};
	return {
		ok: true,
		value: { method: "bank", holderName, accountNumber, ifsc },
	};
}

/** What screens show of a destination: never the whole of it. */
export function destinationHint(destination: PayoutDestination): string {
	if (destination.method === "bank")
		return `••••${destination.accountNumber.slice(-4)}`;
	const [name = "", handle = ""] = destination.upiId.split("@");
	const shown = `${name.slice(0, 2)}••••@${handle}`;
	return shown.length <= 40 ? shown : `${shown.slice(0, 39)}…`;
}

/** "••••234F" */
export function panHint(pan: string): string {
	return `••••${pan.slice(-4)}`;
}

/**
 * The one spelling of a destination, for its fingerprint: the same account
 * typed twice, with or without spaces, is the same destination.
 */
export function destinationKey(destination: PayoutDestination): string {
	return destination.method === "bank"
		? `bank:${destination.ifsc}:${destination.accountNumber}`
		: `upi:${destination.upiId}`;
}

/** A UTR as the bank gives it: 6 to 35 letters and digits. */
export function readUtr(text: string): string | null {
	const utr = squeeze(text).toUpperCase();
	return /^[A-Z0-9]{6,35}$/.test(utr) ? utr : null;
}
