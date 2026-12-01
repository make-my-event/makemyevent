import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { fromQstash, SYNC_ATTEMPTS, scheduleSync } from "@/lib/payment-sync";
import { limited, tooMany } from "@/lib/rate-limit";
import { settleOrder } from "@/lib/settle-order";

/**
 * One scheduled check of an order, called by Upstash QStash (see
 * lib/payment-sync.ts). Nothing happens unless QStash's signature checks
 * out for this URL and this body; the body only names which order to look
 * at, and the order is settled from Cashfree's own record, never from it.
 *
 * Answers 200 when the check is done, whatever it found, scheduling the
 * next one while the order may still be paid; 503 when Cashfree or the
 * database couldn't be reached, so QStash retries this one.
 */

export const dynamic = "force-dynamic";

const BODY_MAX = 1024;

const shape = z.object({
	orderId: z
		.string()
		.regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
	attempt: z.number().int().min(1).max(SYNC_ATTEMPTS),
});

const answer = (status: number, request: string) =>
	NextResponse.json(
		{ ok: status === 200 },
		{
			status,
			headers: { "cache-control": "no-store", "x-request-id": request },
		},
	);

export async function POST(request: Request) {
	const id = randomUUID();
	const slow = await limited("payments.sync", {});
	if (slow) return tooMany(slow);

	const declared = Number(request.headers.get("content-length") ?? "0");
	if (declared > BODY_MAX) return answer(413, id);
	const body = await request.text();
	if (body.length > BODY_MAX) return answer(413, id);
	if (!(await fromQstash(request.headers.get("upstash-signature"), body))) {
		console.warn(JSON.stringify({ event: "sync.refused", request: id }));
		return answer(401, id);
	}

	let parsed: z.infer<typeof shape>;
	try {
		const read = shape.safeParse(JSON.parse(body));
		if (!read.success) return answer(400, id);
		parsed = read.data;
	} catch {
		return answer(400, id);
	}

	const state = await settleOrder(parsed.orderId, "sync");
	if (state === "retry") return answer(503, id);
	const open = state === "pending" || state === "declined";
	if (open) {
		if (parsed.attempt < SYNC_ATTEMPTS)
			await scheduleSync(parsed.orderId, parsed.attempt + 1);
		// The last check, and Cashfree still hasn't closed it: a person
		// should look (the dashboard's order page says why).
		else
			console.error(
				JSON.stringify({
					event: "sync.gave_up",
					request: id,
					order: parsed.orderId,
					state,
				}),
			);
	}
	console.info(
		JSON.stringify({
			event: "sync.checked",
			request: id,
			order: parsed.orderId,
			attempt: parsed.attempt,
			state,
		}),
	);
	return answer(200, id);
}
