import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { readRefundWebhook } from "./cashfree-refund.ts";

/**
 * Reading a Cashfree webhook: whether Cashfree sent it, and which order it
 * is about.
 *
 * Pure (the secret is passed in), so it is tested without one. The route
 * (app/api/webhooks/cashfree) does nothing with a body until
 * verifySignature says yes.
 *
 * Cashfree signs base64(HMAC-SHA256(secret, timestamp + raw body)), the
 * timestamp being the x-webhook-timestamp header. The raw body is signed as
 * sent: it is never parsed and re-serialised first.
 *
 * There is no freshness window. Cashfree's retries (at 2, 10 and 30
 * minutes) and its dashboard resends carry the original timestamp and
 * signature, so a window refuses every one of them; tested in sandbox on
 * 2026-12-01. A replayed webhook can't do harm: it only makes this server
 * ask Cashfree about the order (lib/settle-order.ts), and settling is
 * idempotent.
 *
 * Only the event type, the order id and, for a refund, our refund id are
 * read. What was paid or refunded, and how much, comes from Cashfree's API,
 * never from the body, so the parser works whatever payload version the
 * dashboard sends.
 */

/** Far more than any payment webhook; a runaway body stops here. */
export const WEBHOOK_MAX_BYTES = 64 * 1024;

export type SignatureCheck =
	| { ok: true }
	| { ok: false; reason: "missing" | "mismatch" };

export function verifySignature(input: {
	rawBody: string;
	signature: string | null;
	timestamp: string | null;
	secret: string;
}): SignatureCheck {
	const { rawBody, signature, timestamp, secret } = input;
	if (!signature || !timestamp || !/^\d{10,13}$/.test(timestamp))
		return { ok: false, reason: "missing" };
	const expected = createHmac("sha256", secret)
		.update(timestamp + rawBody)
		.digest();
	const given = Buffer.from(signature, "base64");
	if (given.length !== expected.length || !timingSafeEqual(given, expected))
		return { ok: false, reason: "mismatch" };
	return { ok: true };
}

/** The key payment_events stores it under: retries share a body, so a key. */
export function eventId(rawBody: string): string {
	return createHash("sha256").update(rawBody).digest("hex");
}

const paymentWebhook = z.object({
	type: z.enum([
		"PAYMENT_SUCCESS_WEBHOOK",
		"PAYMENT_FAILED_WEBHOOK",
		"PAYMENT_USER_DROPPED_WEBHOOK",
	]),
	data: z.object({
		order: z.object({
			order_id: z
				.string()
				.regex(
					/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
				),
		}),
	}),
});

export type ReadWebhook =
	| { kind: "payment"; type: string; orderId: string }
	/** A refund of ours changed (REFUND_STATUS_WEBHOOK): which attempt. */
	| {
			kind: "refund";
			type: string;
			orderId: string;
			refundId: string;
			attempt: number;
	  }
	/** Signed by Cashfree, but a kind this app doesn't act on. */
	| { kind: "other"; type: string }
	| { kind: "bad" };

/** The verified body, read. Called only after verifySignature. */
export function readWebhook(rawBody: string): ReadWebhook {
	let json: unknown;
	try {
		json = JSON.parse(rawBody);
	} catch {
		return { kind: "bad" };
	}
	const type =
		typeof json === "object" && json !== null && "type" in json
			? String((json as { type: unknown }).type).slice(0, 64)
			: "";
	if (!type) return { kind: "bad" };
	if (type === "REFUND_STATUS_WEBHOOK") {
		const refund = readRefundWebhook(json);
		// Signed by Cashfree but not one of our refund ids: one made in its
		// dashboard by hand, say. Nothing here to settle.
		return refund
			? { kind: "refund", type, ...refund }
			: { kind: "other", type };
	}
	if (!type.startsWith("PAYMENT_") || type === "PAYMENT_CHARGES_WEBHOOK")
		return { kind: "other", type };
	const read = paymentWebhook.safeParse(json);
	return read.success
		? { kind: "payment", type, orderId: read.data.data.order.order_id }
		: { kind: "bad" };
}
