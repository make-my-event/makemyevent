/**
 * What a paid ticket costs the guest and leaves the organizer, in paise.
 *
 * The fee is 3% + ₹3 of the ticket's price, gateway charges included, shown
 * in two parts:
 *
 *   gateway   2.36%        Cashfree's 2% plus 18% GST on it
 *   platform  0.64% + ₹3   MakeMyEvent's part (no GST: not registered)
 *
 * Each percentage part is rounded up to the paisa on its own, so the fee
 * never comes out under 3% + ₹3. The organizer chooses who pays it: the
 * guest, on top of the price, or the organizer, out of their share.
 *
 * Only whole numbers (bigint) are used: money is never a float. The
 * database works the same amounts out in app.paid_fee() (the paid_checkout
 * migration, then fee_fixed_three), and the database's are the ones charged; a test in
 * packages/db checks the two agree.
 */

/** Rates in basis points (1/100 of a percent): 236 is 2.36%. */
export const PAID_FEE = {
	gatewayBasisPoints: 236n,
	platformBasisPoints: 64n,
	platformFixedMinor: 300n,
} as const;

/** The lowest price a paid ticket may have: ₹10. */
export const PAID_PRICE_MIN_MINOR = 1000n;
/** The highest: ₹10,00,000. Far above any ticket, below any gateway limit. */
export const PAID_PRICE_MAX_MINOR = 100_000_000n;

export type FeePaidBy = "guest" | "organizer";

export type FeeBreakdown = {
	price: bigint;
	gateway: bigint;
	platform: bigint;
	/** gateway + platform */
	fee: bigint;
	/** What the guest pays. */
	total: bigint;
	/** What the organizer is owed. */
	organizerShare: bigint;
};

/** price × rate, rounded up to the paisa. */
function part(price: bigint, basisPoints: bigint): bigint {
	return (price * basisPoints + 9_999n) / 10_000n;
}

export function feeFor(price: bigint, paidBy: FeePaidBy): FeeBreakdown {
	if (price < 0n) throw new RangeError("price below zero");
	if (price === 0n)
		return {
			price,
			gateway: 0n,
			platform: 0n,
			fee: 0n,
			total: 0n,
			organizerShare: 0n,
		};
	const gateway = part(price, PAID_FEE.gatewayBasisPoints);
	const platform =
		part(price, PAID_FEE.platformBasisPoints) + PAID_FEE.platformFixedMinor;
	const fee = gateway + platform;
	return paidBy === "guest"
		? {
				price,
				gateway,
				platform,
				fee,
				total: price + fee,
				organizerShare: price,
			}
		: {
				price,
				gateway,
				platform,
				fee,
				total: price,
				organizerShare: price - fee,
			};
}

/**
 * A price as typed, in rupees ("500", "499.50", "1,200"), to paise. Null
 * when it isn't a plain amount with at most two decimals.
 */
export function rupeesToMinor(text: string): bigint | null {
	const t = text.trim().replace(/^₹\s*/, "").replace(/,/g, "");
	const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(t);
	if (!m) return null;
	const whole = m[1] ?? "0";
	const fraction = (m[2] ?? "").padEnd(2, "0");
	return BigInt(whole) * 100n + BigInt(fraction);
}

/** Paise as the plain decimal Cashfree's API takes: 50000n → "500.00". */
export function minorToDecimal(minor: bigint): string {
	if (minor < 0n) throw new RangeError("amount below zero");
	const whole = minor / 100n;
	const fraction = (minor % 100n).toString().padStart(2, "0");
	return `${whole}.${fraction}`;
}

/** Cashfree's decimal ("500", "500.5", "500.00") back to paise; null if not one. */
export function decimalToMinor(value: number | string): bigint | null {
	const text = typeof value === "number" ? value.toFixed(2) : value.trim();
	return rupeesToMinor(text);
}

const rupees = new Intl.NumberFormat("en-IN", {
	style: "currency",
	currency: "INR",
	minimumFractionDigits: 0,
	maximumFractionDigits: 2,
});

/** ₹500, ₹511.80: whole rupees without decimals, otherwise two. */
export function formatRupees(minor: bigint): string {
	const whole = minor / 100n;
	const paise = minor % 100n;
	const text = rupees.format(Number(whole));
	if (paise === 0n) return text;
	return `${text}.${paise.toString().padStart(2, "0")}`;
}
