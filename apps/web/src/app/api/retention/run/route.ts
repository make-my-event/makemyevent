import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { fromQstash } from "@/lib/payment-sync";
import { limited, tooMany } from "@/lib/rate-limit";
import { runRetention } from "@/lib/retention";

/**
 * The nightly retention job (lib/retention.ts), called by a QStash schedule.
 * Nothing happens unless QStash's signature checks out for this URL; the
 * body carries nothing the job reads.
 *
 * Answers 200 with what it did, 500 when something failed, so QStash
 * retries; every step is safe to run again.
 */

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const BODY_MAX = 1024;

const PATH = "/api/retention/run";

function runUrl(): string {
	const origin = (process.env.PAYMENTS_SYNC_ORIGIN || env.appUrl).replace(
		/\/$/,
		"",
	);
	return `${origin}${PATH}`;
}

export async function POST(request: Request) {
	const id = randomUUID();
	const slow = await limited("retention.run", {});
	if (slow) return tooMany(slow);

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
		console.warn(JSON.stringify({ event: "retention.refused", request: id }));
		return NextResponse.json({ ok: false }, { status: 401 });
	}

	try {
		const report = await runRetention();
		console.info(
			JSON.stringify({ event: "retention.ran", request: id, ...report }),
		);
		return NextResponse.json(
			{ ok: true, ...report },
			{ headers: { "cache-control": "no-store", "x-request-id": id } },
		);
	} catch (error) {
		console.error(
			JSON.stringify({
				event: "retention.failed",
				request: id,
				error: error instanceof Error ? error.message : "unknown",
			}),
		);
		return NextResponse.json({ ok: false }, { status: 500 });
	}
}
