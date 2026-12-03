/**
 * A price for people to read: "₹500", "₹511.80", "$12". Whole amounts drop
 * the decimals. Takes minor units as the database gives them (a bigint read
 * as a string), and the event's currency, India's when it has none.
 */
export function formatMoney(minor: string, currency: string | null): string {
	const amount = Number(minor) / 100;
	try {
		return new Intl.NumberFormat("en-IN", {
			style: "currency",
			currency: currency ?? "INR",
			maximumFractionDigits: Number.isInteger(amount) ? 0 : 2,
		}).format(amount);
	} catch {
		return amount.toFixed(2);
	}
}
