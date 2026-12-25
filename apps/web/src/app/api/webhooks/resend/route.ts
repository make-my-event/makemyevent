import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { asMailReports } from "@/lib/db";
import { limited, tooMany } from "@/lib/rate-limit";
import {
	readReport,
	verifyWebhook,
	WEBHOOK_MAX_BYTES,
} from "@/lib/resend-webhook";

/**
 * Resend's webhooks for bounces and spam complaints (set up in Resend with
 * the events email.bounced and email.complained, signing secret in
 * RESEND_WEBHOOK_SECRET).
 *
 * In order:
 *   1. the network is rate limited (generously: Resend's bursts pass);
 *   2. the body is read raw, at most 64 KB, and its Svix signature checked
 *      against our secret: nothing is written before this;
 *   3. a hard bounce or spam report on one of our invite emails is recorded
 *      once (the svix-id; a retry is a duplicate), which may pause that
 *      sender's invite emails (20261219140000_mail_reports);
 *   4. 200 is answered.
 *
 * Resend itself stops sending to the address (its suppression list), so
 * nothing else is done here.
 *
 * Answers: 200 once recorded, or for anything this app ignores; 401 for a
 * signature that doesn't check out; 400 for a signed body that can't be
 * read; 503 when unconfigured or the database couldn't record it, so Resend
 * retries.
 *
 * Logs one JSON line per webhook, with a request id: never the body or an
 * email address.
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
	const slow = await limited("resend.webhook", {});
	if (slow) {
		log("warn", "resend.webhook_limited", { request: id });
		return tooMany(slow);
	}
	const secret = process.env.RESEND_WEBHOOK_SECRET;
	if (!secret) {
		log("error", "resend.webhook_unconfigured", { request: id });
		return answer(503, id);
	}

	const body = await rawBody(request);
	if (body === null) {
		log("warn", "resend.webhook_too_large", { request: id });
		return answer(413, id);
	}
	const svixId = request.headers.get("svix-id");
	const check = verifyWebhook({
		rawBody: body,
		id: svixId,
		timestamp: request.headers.get("svix-timestamp"),
		signature: request.headers.get("svix-signature"),
		secret,
		now: Math.floor(Date.now() / 1000),
	});
	if (!check.ok) {
		log(
			check.reason === "secret" ? "error" : "warn",
			"resend.webhook_refused",
			{
				request: id,
				reason: check.reason,
			},
		);
		return check.reason === "secret" ? answer(503, id) : answer(401, id);
	}

	const read = readReport(body);
	if (read.kind === "bad") {
		log("error", "resend.webhook_unreadable", { request: id });
		return answer(400, id);
	}
	if (read.kind === "other") {
		log("info", "resend.webhook_ignored", { request: id, type: read.type });
		return answer(200, id);
	}

	if (read.kind === "certificate") {
		try {
			await asMailReports(
				(tx) => tx.$executeRaw`
					SELECT app.record_certificate_mail(
						${read.issueId}::uuid, ${read.state})`,
			);
		} catch {
			log("error", "resend.webhook_not_recorded", {
				request: id,
				report: `certificate_${read.state}`,
			});
			return answer(503, id);
		}
		log("info", "resend.webhook_recorded", {
			request: id,
			report: `certificate_${read.state}`,
		});
		return answer(200, id);
	}

	if (read.kind === "post_event") {
		try {
			await asMailReports(
				(tx) => tx.$executeRaw`
					SELECT app.record_post_event_mail(
						${read.sendId}::uuid, ${read.state})`,
			);
		} catch {
			log("error", "resend.webhook_not_recorded", {
				request: id,
				report: `post_event_${read.state}`,
			});
			return answer(503, id);
		}
		log("info", "resend.webhook_recorded", {
			request: id,
			report: `post_event_${read.state}`,
		});
		return answer(200, id);
	}

	let outcome: string;
	try {
		const [row] = await asMailReports(
			(tx) => tx.$queryRaw<{ outcome: string }[]>`
				SELECT app.record_mail_report(
					${svixId}, ${read.report}, ${read.emailId},
					${read.eventId}::uuid, ${read.organizationId}::uuid,
					${read.hostUserId}::uuid
				) AS outcome`,
		);
		outcome = row?.outcome ?? "recorded";
	} catch {
		log("error", "resend.webhook_not_recorded", {
			request: id,
			report: read.report,
		});
		return answer(503, id);
	}
	log(outcome === "paused" ? "warn" : "info", "resend.webhook_recorded", {
		request: id,
		report: read.report,
		outcome,
		event: read.eventId,
		org: read.organizationId,
	});
	return answer(200, id);
}
