/**
 * How a guest paid at checkout, in a few plain groups, from Cashfree's
 * payment_group on the successful payment. Stored on the order
 * (20270108090000_payment_method), whose check allows these values only.
 */
export const PAYMENT_METHODS = [
	"upi",
	"card",
	"net_banking",
	"wallet",
	"pay_later",
	"emi",
	"other",
] as const;

export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
	upi: "UPI",
	card: "Card",
	net_banking: "Netbanking",
	wallet: "Wallet",
	pay_later: "Pay later",
	emi: "EMI",
	other: "Other",
};

/**
 * Cashfree's payment_group ("upi", "credit_card", "upi_credit_card",
 * "cardless_emi", ...) as one of ours. UPI first, since "upi_credit_card"
 * is a UPI payment from a credit card; then EMI, since "credit_card_emi" is
 * an EMI. Null when Cashfree gave none.
 */
export function paymentMethodOf(
	group: string | null | undefined,
): PaymentMethod | null {
	if (!group) return null;
	const g = group.trim().toLowerCase();
	if (g === "") return null;
	if (g.startsWith("upi")) return "upi";
	if (g.includes("emi")) return "emi";
	if (g.includes("card")) return "card";
	if (g === "net_banking" || g === "netbanking") return "net_banking";
	if (g === "wallet" || g === "app") return "wallet";
	if (g === "pay_later" || g === "paylater") return "pay_later";
	return "other";
}

/** A stored method's label; null for an order paid before it was kept. */
export function paymentMethodLabel(method: string | null): string | null {
	if (!method) return null;
	return (PAYMENT_METHOD_LABELS as Record<string, string>)[method] ?? "Other";
}
