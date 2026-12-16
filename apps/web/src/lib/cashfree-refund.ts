import { createHash } from "node:crypto";
import { decimalToMinor } from "@makemyevent/core/fees";
import { z } from "zod";

/**
 * Reading Cashfree's refund records (API 2026-01-01): the Create Refund and
 * Get Refund answers, and the refund webhook. Pure, so it is tested without
 * Cashfree (cashfree-refund.test.ts); lib/cashfree.ts asks, lib/refunds.ts
 * records.
 *
 * Each attempt at a refund goes to Cashfree under its own refund id: ours,
 * letters and digits only (Cashfree's rule, 3 to 40 characters), so a
 * retried call can't refund twice and an old attempt's answer is told
 * apart from the current one's.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** "r" + the refund's id without dashes + "a" + the attempt: 36 at most. */
export function cashfreeRefundId(refundId: string, attempt: number): string {
	if (!UUID.test(refundId) || !Number.isInteger(attempt) || attempt < 1)
		throw new Error("Not a refund attempt");
	return `r${refundId.replaceAll("-", "")}a${attempt}`;
}

/** The refund and attempt a Cashfree refund id names, or null if not ours. */
export function readRefundId(
	id: string,
): { refundId: string; attempt: number } | null {
	const match = /^r([0-9a-f]{32})a([1-9][0-9]?)$/.exec(id);
	if (!match?.[1] || !match[2]) return null;
	const hex = match[1];
	return {
		refundId: `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`,
		attempt: Number(match[2]),
	};
}

/** Cashfree's x-idempotency-key is a UUID: one per attempt, always the same. */
export function refundIdempotencyKey(cashfreeId: string): string {
	const hex = createHash("sha256").update(`refund:${cashfreeId}`).digest("hex");
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

const refundEntity = z.object({
	refund_id: z.string(),
	order_id: z.string(),
	cf_refund_id: z
		.union([z.string(), z.number().int()])
		.transform(String)
		.pipe(z.string().regex(/^[0-9A-Za-z_-]{1,64}$/))
		.nullish()
		.catch(null),
	refund_amount: z.union([z.number(), z.string()]),
	refund_currency: z.string().regex(/^[A-Z]{3}$/),
	refund_status: z.string().regex(/^[A-Z_]{1,40}$/),
	status_description: z.string().nullish(),
});

export type CashfreeRefund = {
	/** SUCCESS, PENDING, PENDING_APPROVAL, ONHOLD, CANCELLED or REJECTED. */
	status: string;
	cfRefundId: string | null;
	amountMinor: bigint;
	currency: string;
	/** Cashfree's description, cut to fit; null when it gave none. */
	note: string | null;
};

/** Null when the answer isn't this attempt's refund. */
export function readRefund(
	json: unknown,
	orderId: string,
	cashfreeId: string,
): CashfreeRefund | null {
	const read = refundEntity.safeParse(json);
	if (
		!read.success ||
		read.data.order_id !== orderId ||
		read.data.refund_id !== cashfreeId
	)
		return null;
	const amountMinor = decimalToMinor(read.data.refund_amount);
	if (amountMinor === null) return null;
	const note = read.data.status_description?.trim().slice(0, 200) || null;
	return {
		status: read.data.refund_status,
		cfRefundId: read.data.cf_refund_id ?? null,
		amountMinor,
		currency: read.data.refund_currency,
		note,
	};
}

const refundWebhook = z.object({
	type: z.literal("REFUND_STATUS_WEBHOOK"),
	data: z.object({
		refund: z.object({
			order_id: z.string().regex(UUID),
			refund_id: z.string().max(40),
		}),
	}),
});

/**
 * A verified refund webhook's order and attempt, or null when it isn't one
 * of ours. Only those are read: what happened comes from Get Refund.
 */
export function readRefundWebhook(
	json: unknown,
): { orderId: string; refundId: string; attempt: number } | null {
	const read = refundWebhook.safeParse(json);
	if (!read.success) return null;
	const ours = readRefundId(read.data.data.refund.refund_id);
	return ours ? { orderId: read.data.data.refund.order_id, ...ours } : null;
}
