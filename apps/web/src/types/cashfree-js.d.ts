/**
 * The part of @cashfreepayments/cashfree-js this app uses: it ships no
 * types. Only Redirect Checkout, which leaves this page for Cashfree's.
 */
declare module "@cashfreepayments/cashfree-js" {
	export type CashfreeCheckoutResult = {
		error?: { message?: string };
		redirect?: boolean;
	};
	export type Cashfree = {
		checkout(options: {
			paymentSessionId: string;
			redirectTarget: "_self" | "_top" | "_blank";
		}): Promise<CashfreeCheckoutResult | undefined>;
	};
	export function load(options: {
		mode: "sandbox" | "production";
	}): Promise<Cashfree | null>;
}
