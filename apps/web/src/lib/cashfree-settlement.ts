import { decimalToMinor } from "@makemyevent/core/fees";
import { z } from "zod";

/**
 * Reading Cashfree's Get Settlements by Order ID answer (API 2026-01-01):
 * whether that order's money has reached our bank.
 *
 * Pure, so it is tested without Cashfree (cashfree-settlement.test.ts);
 * lib/cashfree.ts asks and lib/settlement-sync.ts records. Settled only when
 * the settlement's status is SUCCESS ("credited to your bank account"),
 * with a settlement id and both amounts. PENDING, PENDING_WITH_CASHFREE,
 * PENDING_WITH_BANK, FAILED (Cashfree retries those) and no settlement yet
 * are all "waiting".
 */

const id = z
	.union([z.string(), z.number().int()])
	.transform(String)
	.pipe(z.string().regex(/^[0-9A-Za-z_-]{1,64}$/));

const amount = z.union([z.number(), z.string()]);

const settlementEntity = z.object({
	order_details: z.object({ order_id: z.string() }),
	payment_details: z.object({
		cf_payment_id: id.nullish(),
		payment_amount: amount.nullish(),
		payment_currency: z.string().nullish(),
		settlement_amount: amount.nullish(),
	}),
	settlement_details: z
		.object({
			cf_settlement_id: id.nullish().catch(null),
			status: z.string().max(40).nullish(),
			settlement_utr: z.string().nullish(),
			settlement_processed_on: z.string().max(40).nullish(),
			settlement_currency: z.string().nullish(),
		})
		.nullish(),
});

export type CashfreeSettlement =
	/** Credited to our bank: what reached it, and Cashfree's references. */
	| {
			state: "settled";
			settlementId: string;
			/** The bank transfer's reference; null when Cashfree gave none. */
			utr: string | null;
			cfPaymentId: string | null;
			/** The payment Cashfree settled: the order's total. */
			paymentMinor: bigint;
			/** What reached our bank, after Cashfree's charges. */
			settledMinor: bigint;
			currency: string;
			at: Date | null;
	  }
	/** Not yet, or Cashfree's settlement failed and will be retried. */
	| { state: "waiting"; status: string | null };

const UTR = /^[0-9A-Za-z_-]{1,64}$/;
const CURRENCY = /^[A-Z]{3}$/;

/** Null when the answer isn't a settlement of this order. */
export function readSettlement(
	json: unknown,
	orderId: string,
): CashfreeSettlement | null {
	const read = settlementEntity.safeParse(json);
	if (!read.success || read.data.order_details.order_id !== orderId)
		return null;
	const pay = read.data.payment_details;
	const set = read.data.settlement_details;
	const status = set?.status || null;
	if (status !== "SUCCESS" || !set?.cf_settlement_id)
		return { state: "waiting", status };
	const paymentMinor =
		pay.payment_amount == null ? null : decimalToMinor(pay.payment_amount);
	const settledMinor =
		pay.settlement_amount == null
			? null
			: decimalToMinor(pay.settlement_amount);
	const currency = set.settlement_currency || pay.payment_currency || "";
	if (
		paymentMinor === null ||
		settledMinor === null ||
		!CURRENCY.test(currency)
	)
		return null;
	const utr =
		set.settlement_utr && UTR.test(set.settlement_utr)
			? set.settlement_utr
			: null;
	const at = set.settlement_processed_on
		? new Date(set.settlement_processed_on)
		: null;
	return {
		state: "settled",
		settlementId: set.cf_settlement_id,
		utr,
		cfPaymentId: pay.cf_payment_id ?? null,
		paymentMinor,
		settledMinor,
		currency,
		at: at && !Number.isNaN(at.getTime()) ? at : null,
	};
}
