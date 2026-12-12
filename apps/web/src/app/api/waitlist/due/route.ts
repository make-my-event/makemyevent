import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { limited, tooMany } from "@/lib/rate-limit";
import { fromQstashDue, runWaitlist } from "@/lib/waitlist";

/**
 * An offer's time is up: QStash calls this (lib/waitlist.ts), and the
 * event's waiting lists are brought up to date. Nothing happens unless
 * QStash's signature checks out for this URL and this body; the body only
 * names the event, and the database decides what has lapsed.
 */

export const dynamic = "force-dynamic";

const BODY_MAX = 512;

const shape = z.object({
	eventId: z
		.string()
		.regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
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
	const slow = await limited("waitlist.due", {});
	if (slow) return tooMany(slow);

	const declared = Number(request.headers.get("content-length") ?? "0");
	if (declared > BODY_MAX) return answer(413, id);
	const body = await request.text();
	if (body.length > BODY_MAX) return answer(413, id);
	if (!(await fromQstashDue(request.headers.get("upstash-signature"), body))) {
		console.warn(JSON.stringify({ event: "waitlist.refused", request: id }));
		return answer(401, id);
	}

	let eventId: string;
	try {
		const read = shape.safeParse(JSON.parse(body));
		if (!read.success) return answer(400, id);
		eventId = read.data.eventId;
	} catch {
		return answer(400, id);
	}

	await runWaitlist(eventId);
	return answer(200, id);
}
