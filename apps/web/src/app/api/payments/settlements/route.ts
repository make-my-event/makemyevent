import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { fromQstash } from "@/lib/payment-sync";
import { limited, tooMany } from "@/lib/rate-limit";
import { type RefundReport, syncRefunds } from "@/lib/refunds";
import { syncSettlements } from "@/lib/settlement-sync";

/**
 * The money sweep, called by a QStash schedule a few times a day: Cashfree's
 * settlements (lib/settlement-sync.ts), then refunds (lib/refunds.ts): the
 * automatic ones made, the unsent sent, the waiting asked about. Nothing happens unless QStash's signature
 * checks out for this URL; the body carries nothing the sweep reads, and
 * every settlement comes from Cashfree's own record.
 *
 * Answers 200 with counts when the run is done, 503 when Cashfree or the
 * database couldn't be reached at all, so QStash retries; running again is
 * always safe.
 */

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const BODY_MAX = 1024;

const PATH = "/api/payments/settlements";

function runUrl(): string {
	const origin = (process.env.PAYMENTS_SYNC_ORIGIN || env.appUrl).replace(
		/\/$/,
		"",
	);
	return `${origin}${PATH}`;
}

export async function POST(request: Request) {
	const id = randomUUID();
	const slow = await limited("settlements.run", {});
	if (slow) return tooMany(slow);

	const declared = Number(request.headers.get("content-length") ?? "0");
	if (declared > BODY_MAX)
		return NextResponse.json({ ok: false }, { status: 413 });
	const body = await request.text();
	if (body.length > BODY_MAX)
		return NextResponse.json({ ok: false }, { status: 413 });
	if (
		!(await fromQstash(
			request.headers.get("upstash-signature"),
			body,
			runUrl(),
		))
	) {
		console.warn(JSON.stringify({ event: "settlements.refused", request: id }));
		return NextResponse.json({ ok: false }, { status: 401 });
	}

	let refunds: RefundReport | null = null;
	try {
		refunds = await syncRefunds();
	} catch {
		console.error(JSON.stringify({ event: "refunds.run_failed", request: id }));
	}
	try {
		const report = await syncSettlements();
		console.info(
			JSON.stringify({
				event: "settlements.ran",
				request: id,
				...report,
				refunds,
			}),
		);
		const down =
			refunds === null || (report.asked > 0 && report.failed === report.asked);
		return NextResponse.json(
			{ ok: !down, ...report, refunds },
			{
				status: down ? 503 : 200,
				headers: { "cache-control": "no-store", "x-request-id": id },
			},
		);
	} catch {
		console.error(
			JSON.stringify({ event: "settlements.run_failed", request: id }),
		);
		return NextResponse.json(
			{ ok: false },
			{
				status: 503,
				headers: { "cache-control": "no-store", "x-request-id": id },
			},
		);
	}
}
