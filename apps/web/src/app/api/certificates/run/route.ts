import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { fromQstashRun, runCertificate } from "@/lib/certificate-send";
import { limited, tooMany } from "@/lib/rate-limit";

/**
 * A certificate's time has come, or a large send continues: QStash calls
 * this (lib/certificate-send.ts). Nothing happens unless QStash's signature
 * checks out for this URL and this body; the body only names the
 * certificate, and the database decides what is due and who gets it.
 *
 * Answers 200 with what it did, 500 when something failed, so QStash
 * retries; every step is safe to run again.
 */

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const BODY_MAX = 512;

const shape = z.object({ certificateId: z.uuid() });

const answer = (status: number, request: string, extra = {}) =>
	NextResponse.json(
		{ ok: status === 200, ...extra },
		{
			status,
			headers: { "cache-control": "no-store", "x-request-id": request },
		},
	);

export async function POST(request: Request) {
	const id = randomUUID();
	const slow = await limited("certificates.run", {});
	if (slow) return tooMany(slow);

	const declared = Number(request.headers.get("content-length") ?? "0");
	if (declared > BODY_MAX) return answer(413, id);
	const body = await request.text();
	if (body.length > BODY_MAX) return answer(413, id);
	if (!(await fromQstashRun(request.headers.get("upstash-signature"), body))) {
		console.warn(
			JSON.stringify({ event: "certificates.refused", request: id }),
		);
		return answer(401, id);
	}

	let certificateId: string;
	try {
		const read = shape.safeParse(JSON.parse(body));
		if (!read.success) return answer(400, id);
		certificateId = read.data.certificateId;
	} catch {
		return answer(400, id);
	}

	try {
		const report = await runCertificate(certificateId);
		console.info(
			JSON.stringify({
				event: "certificates.ran",
				request: id,
				certificateId,
				...report,
			}),
		);
		return answer(200, id, report);
	} catch (error) {
		console.error(
			JSON.stringify({
				event: "certificates.failed",
				request: id,
				certificateId,
				error: error instanceof Error ? error.message : "unknown",
			}),
		);
		return answer(500, id);
	}
}
