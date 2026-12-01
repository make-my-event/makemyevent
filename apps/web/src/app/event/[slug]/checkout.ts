/**
 * Opens Cashfree's hosted payment page in this tab (Redirect Checkout).
 *
 * The SDK is loaded only now, when Pay is pressed, so the event page never
 * carries it. It adds one script from sdk.cashfree.com, which the page's
 * nonce-based policy lets our own code load (strict-dynamic); Cashfree's
 * hosts are allowed for the redirect (lib/csp.ts). Card details are typed
 * on Cashfree's page only, never on ours.
 *
 * Resolves when the browser is on its way; rejects when the page couldn't
 * open (the script was blocked or Cashfree answered with an error).
 */
export async function openCheckout(pay: {
	session: string;
	mode: "sandbox" | "production";
}): Promise<void> {
	const { load } = await import("@cashfreepayments/cashfree-js");
	const cashfree = await load({ mode: pay.mode });
	if (!cashfree) throw new Error("Cashfree.js didn't load");
	const result = await cashfree.checkout({
		paymentSessionId: pay.session,
		redirectTarget: "_self",
	});
	if (result?.error) throw new Error("Cashfree couldn't open the payment");
}
