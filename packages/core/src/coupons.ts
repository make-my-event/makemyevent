/**
 * Coupons: discount codes on an event's paid tickets.
 *
 * A code is worth a percentage (1–100) or an amount off each place. The
 * database works the price out at checkout (app.coupon_price, in the
 * coupons migration); couponPrice here is the same rule, for the event page
 * and the dashboard to show, and a test checks the two agree:
 *
 *   - a percentage is rounded down to the paisa (₹333.33 at 10% is ₹33.33 off);
 *   - an amount never takes a price below ₹0;
 *   - a price left between ₹0 and ₹10 is charged ₹10, since the fixed ₹3 fee
 *     would otherwise be most of it.
 *
 * The dashboard refuses a code that would leave any of its tickets between
 * ₹0 and ₹10 (couponTicketProblem), so guests never meet the last rule
 * unless a ticket's price changes after the code is made.
 */

import { PAID_PRICE_MIN_MINOR, formatRupees, rupeesToMinor } from "./fees.ts";

export type CouponKind = "percent" | "amount";

/** Upper-case letters, digits, - and _; 3 to 30 of them. */
export const COUPON_CODE_PATTERN = /^[A-Z0-9_-]{3,30}$/;
export const COUPON_MAX_USES = 1_000_000;
/** The dearest a ticket may be (fees.ts); no amount off is more. */
export const COUPON_AMOUNT_MAX_MINOR = 100_000_000n;

/** A code as typed: spaces around it gone, upper-case. */
export function cleanCouponCode(text: string): string {
	return text.trim().toUpperCase();
}

/** One place's price after a code, in paise. */
export function couponPrice(
	price: bigint,
	kind: CouponKind,
	value: bigint,
): bigint {
	if (price < 0n) throw new RangeError("price below zero");
	const off =
		kind === "percent" ? (price * value) / 100n : value < price ? value : price;
	const left = price - off;
	if (left > 0n && left < PAID_PRICE_MIN_MINOR)
		return price < PAID_PRICE_MIN_MINOR ? price : PAID_PRICE_MIN_MINOR;
	return left;
}

/** "20% off", "₹100 off". */
export function couponValueText(kind: CouponKind, value: bigint): string {
	return kind === "percent" ? `${value}% off` : `${formatRupees(value)} off`;
}

/** As sent from the dashboard's form; dates already turned into instants. */
export type CouponInput = {
	code: string;
	kind: string;
	/** "20" for 20%, "100" or "99.50" for an amount in rupees. */
	value: string;
	allTickets: boolean;
	ticketIds: string[];
	/** Empty for no limit. */
	maxUses: string;
	startsAt: Date | null;
	endsAt: Date | null;
	active: boolean;
};

export type CouponValue = {
	code: string;
	kind: CouponKind;
	/** A percentage, or paise. */
	value: bigint;
	allTickets: boolean;
	ticketIds: string[];
	maxUses: number | null;
	startsAt: Date | null;
	endsAt: Date | null;
	active: boolean;
};

export type CouponField =
	| "code"
	| "value"
	| "tickets"
	| "maxUses"
	| "startsAt"
	| "endsAt";

export function readCoupon(
	input: CouponInput,
):
	| { ok: true; value: CouponValue }
	| { ok: false; field: CouponField; message: string } {
	const code = cleanCouponCode(input.code);
	if (!COUPON_CODE_PATTERN.test(code))
		return {
			ok: false,
			field: "code",
			message:
				code.length < 3 || code.length > 30
					? "Use 3 to 30 characters."
					: "Use letters, numbers, - and _ only, with no spaces.",
		};
	const kind: CouponKind = input.kind === "amount" ? "amount" : "percent";
	let value: bigint;
	if (kind === "percent") {
		const t = input.value.trim().replace(/%$/, "");
		if (!/^\d{1,3}$/.test(t) || Number(t) < 1 || Number(t) > 100)
			return {
				ok: false,
				field: "value",
				message: "Enter a whole percentage from 1 to 100.",
			};
		value = BigInt(t);
	} else {
		const minor = rupeesToMinor(input.value);
		if (minor === null || minor < 1n || minor > COUPON_AMOUNT_MAX_MINOR)
			return {
				ok: false,
				field: "value",
				message: "Enter an amount in rupees, like 100 or 99.50.",
			};
		value = minor;
	}
	const ticketIds = [...new Set(input.ticketIds)];
	if (!input.allTickets && ticketIds.length === 0)
		return {
			ok: false,
			field: "tickets",
			message: "Choose at least one ticket, or all paid tickets.",
		};
	let maxUses: number | null = null;
	const uses = input.maxUses.trim().replace(/,/g, "");
	if (uses !== "") {
		if (
			!/^\d{1,7}$/.test(uses) ||
			Number(uses) < 1 ||
			Number(uses) > COUPON_MAX_USES
		)
			return {
				ok: false,
				field: "maxUses",
				message:
					"Enter how many places it can discount, 1 or more, or leave it empty.",
			};
		maxUses = Number(uses);
	}
	if (input.startsAt && input.endsAt && input.endsAt <= input.startsAt)
		return {
			ok: false,
			field: "endsAt",
			message: "End it after it starts.",
		};
	return {
		ok: true,
		value: {
			code,
			kind,
			value,
			allTickets: input.allTickets,
			ticketIds: input.allTickets ? [] : ticketIds,
			maxUses,
			startsAt: input.startsAt,
			endsAt: input.endsAt,
			active: input.active,
		},
	};
}

/**
 * The tickets a code would leave between ₹0 and ₹10, in words, or null when
 * none: "Takes Student (₹15) to ₹5. Make it ₹5 or less off, or take the
 * whole price." A code is never saved with such a ticket.
 */
export function couponTicketProblem(
	kind: CouponKind,
	value: bigint,
	tickets: { name: string; priceMinor: bigint }[],
): string | null {
	for (const t of tickets) {
		if (t.priceMinor <= 0n) continue;
		const off =
			kind === "percent"
				? (t.priceMinor * value) / 100n
				: value < t.priceMinor
					? value
					: t.priceMinor;
		const left = t.priceMinor - off;
		if (left > 0n && left < PAID_PRICE_MIN_MINOR)
			return `This takes ${t.name} (${formatRupees(t.priceMinor)}) to ${formatRupees(left)}, below the ₹10 a paid ticket must cost. Make the discount smaller, or take the whole price off.`;
	}
	return null;
}
