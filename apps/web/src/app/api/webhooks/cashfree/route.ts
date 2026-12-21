import { randomUUID } from "node:crypto";
import { after, NextResponse } from "next/server";
import { webhookSecret } from "@/lib/cashfree";
import {
	eventId,
	readWebhook,
	verifySignature,
	WEBHOOK_MAX_BYTES,
} from "@/lib/cashfree-webhook";
import { asPayments } from "@/lib/db";
import { limited, tooMany } from "@/lib/rate-limit";
import { checkRefund, sendRefundNotices } from "@/lib/refunds";
import { settleOrder } from "@/lib/settle-order";

/**
 * Cashfree's payment webhooks (success, failed, user dropped) and refund
 * webhooks (a refund of ours succeeded or was cancelled).
 *
 * Cashfree's guidance: answer 200 straight after checking the signature,
 * then do the work. So, in order:
 *   1. the network is rate limited (generously: Cashfree's bursts pass);
 *   2. the body is read raw, at most 64 KB, and its signature checked
 *      against our Cashfree secret: nothing is written before this;
 *   3. it is recorded once in payment_events (a retry is a duplicate);
 *   4. 200 is answered;
 *   5. after the answer, the order is settled from Cashfree's own record
 *      (lib/settle-order.ts), which also emails the pass; for a refund,
 *      that refund is read back from Cashfree and settled (lib/refunds.ts).
 *
 * The webhook is a reason to look, not the answer: what was paid comes from
 * Cashfree's API. If step 5 fails, the order page and the scheduled sync
 * settle it (lib/payment-sync.ts).
 *
 * Answers: 200 once recorded, or for a kind this app ignores; 401 for a
 * signature that doesn't check out; 400 for a signed body that isn't a
 * payment webhook; 503 when the database couldn't record it, so Cashfree
 * retries.
 *
 * Logs one JSON line per webhook, with a request id and the order id: never
 * the body, an email or a phone number.
 */

export const dynamic = "force-dynamic";

function log(
	level: "info" | "warn" | "error",
	event: string,
	detail: Record<string, unknown>,
) {
	const line = JSON.stringify({ event, ...detail });
	if (level === "error") console.error(line);
	else if (level === "warn") console.warn(line);
	else console.info(line);
}

const answer = (status: number, request: string) =>
	NextResponse.json(
		{ ok: status === 200 },
		{
			status,
			headers: { "cache-control": "no-store", "x-request-id": request },
		},
	);

/** The body, or null when it is larger than any webhook. */
async function rawBody(request: Request): Promise<string | null> {
	const declared = Number(request.headers.get("content-length") ?? "0");
	if (declared > WEBHOOK_MAX_BYTES) return null;
	const reader = request.body?.getReader();
	if (!reader) return "";
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > WEBHOOK_MAX_BYTES) {
			await reader.cancel();
			return null;
		}
		chunks.push(value);
	}
	return Buffer.concat(chunks).toString("utf8");
}

export async function POST(request: Request) {
	const id = randomUUID();
	const slow = await limited("cashfree.webhook", {});
	if (slow) {
		log("warn", "cashfree.webhook_limited", { request: id });
		return tooMany(slow);
	}
	const secret = webhookSecret();
	if (!secret) {
		log("error", "cashfree.webhook_unconfigured", { request: id });
		return answer(503, id);
	}

	const body = await rawBody(request);
	if (body === null) {
		log("warn", "cashfree.webhook_too_large", { request: id });
		return answer(413, id);
	}
	const check = verifySignature({
		rawBody: body,
		signature: request.headers.get("x-webhook-signature"),
		timestamp: request.headers.get("x-webhook-timestamp"),
		secret,
	});
	if (!check.ok) {
		log("warn", "cashfree.webhook_refused", {
			request: id,
			reason: check.reason,
		});
		return answer(401, id);
	}

	const read = readWebhook(body);
	if (read.kind === "bad") {
		log("error", "cashfree.webhook_unreadable", { request: id });
		return answer(400, id);
	}
	if (read.kind === "other") {
		log("info", "cashfree.webhook_ignored", { request: id, type: read.type });
		return answer(200, id);
	}

	const order = read.orderId;
	try {
		await asPayments(
			(tx) => tx.$queryRaw`
				SELECT app.record_payment_event(
					${eventId(body)}, ${read.type}, ${order}::uuid, ${body}::jsonb
				)`,
		);
	} catch {
		log("error", "cashfree.webhook_not_recorded", { request: id, order });
		return answer(503, id);
	}

	// Settled after the answer. A retry of the same webhook settles again,
	// which is harmless: an order, or a refund, is settled once.
	if (read.kind === "refund") {
		after(async () => {
			const state = await checkRefund(read.refundId, read.attempt, order).catch(
				() => "retry",
			);
			if (state === "pending" || state === "succeeded")
				await sendRefundNotices().catch(() => 0);
			log("info", "cashfree.webhook_handled", {
				request: id,
				order,
				refund: read.refundId,
				type: read.type,
				state,
			});
		});
		return answer(200, id);
	}
	after(async () => {
		const state = await settleOrder(order, "webhook").catch(() => "retry");
		log("info", "cashfree.webhook_handled", {
			request: id,
			order,
			type: read.type,
			state,
		});
	});
	return answer(200, id);
}
