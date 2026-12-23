import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

/**
 * Reading a Resend webhook: whether Resend sent it, and whether it reports a
 * bounce or spam complaint on one of our invite emails.
 *
 * Pure (the secret and the clock are passed in), so it is tested without
 * either. The route (app/api/webhooks/resend) does nothing with a body until
 * verifyWebhook says yes.
 *
 * Resend signs with Svix (docs.svix.com/receiving/verifying-payloads/
 * how-manual): base64(HMAC-SHA256(key, `${svix-id}.${svix-timestamp}.${raw
 * body}`)), the key being the base64 after "whsec_" in the signing secret.
 * The svix-signature header lists one or more "v1,<base64>", space
 * separated; any match is enough. The raw body is checked as sent, never
 * parsed and re-serialised first.
 *
 * A timestamp more than five minutes from our clock is refused, so a
 * captured webhook can't be replayed later. Retries are signed again with a
 * fresh timestamp and the same svix-id, which is what makes a retry a
 * duplicate (resend.com/docs/webhooks/retries-and-replays).
 */

/** Far more than any email webhook; a runaway body stops here. */
export const WEBHOOK_MAX_BYTES = 64 * 1024;
export const TOLERANCE_SECONDS = 5 * 60;

export type WebhookCheck =
	| { ok: true }
	| { ok: false; reason: "missing" | "stale" | "mismatch" | "secret" };

export function verifyWebhook(input: {
	rawBody: string;
	id: string | null;
	timestamp: string | null;
	signature: string | null;
	secret: string;
	/** Seconds since the epoch. */
	now: number;
}): WebhookCheck {
	const { rawBody, id, timestamp, signature, secret, now } = input;
	if (!secret.startsWith("whsec_")) return { ok: false, reason: "secret" };
	const key = Buffer.from(secret.slice("whsec_".length), "base64");
	if (key.length === 0) return { ok: false, reason: "secret" };
	if (
		!id ||
		id.length > 100 ||
		!signature ||
		!timestamp ||
		!/^\d{1,12}$/.test(timestamp)
	)
		return { ok: false, reason: "missing" };
	if (Math.abs(now - Number(timestamp)) > TOLERANCE_SECONDS)
		return { ok: false, reason: "stale" };
	const expected = createHmac("sha256", key)
		.update(`${id}.${timestamp}.${rawBody}`)
		.digest();
	const matches = signature.split(" ").some((part) => {
		const [version, value] = part.split(",", 2);
		if (version !== "v1" || !value) return false;
		const given = Buffer.from(value, "base64");
		return given.length === expected.length && timingSafeEqual(given, expected);
	});
	return matches ? { ok: true } : { ok: false, reason: "mismatch" };
}

const uuid = z.uuid();

const webhook = z.object({
	type: z.string().max(100),
	data: z
		.object({
			email_id: z.string().max(100).optional(),
			// Resend sends tags back as a map of name to value.
			tags: z.record(z.string(), z.string()).optional(),
			bounce: z
				.object({
					type: z.string().max(40).optional(),
					subType: z.string().max(40).optional(),
				})
				.optional(),
		})
		.optional(),
});

export type MailReport =
	| { kind: "bad" }
	/** A certificate email's fate, for the organizer's report. */
	| {
			kind: "certificate";
			issueId: string;
			state: "delivered" | "bounced" | "complained";
	  }
	/** A thank-you or sorry email's fate, for the organizer's report. */
	| {
			kind: "post_event";
			sendId: string;
			state: "delivered" | "bounced" | "complained";
	  }
	/** A type we don't act on, or an email that isn't one of our invites. */
	| { kind: "other"; type: string }
	| {
			kind: "report";
			report: "bounce" | "complaint";
			emailId: string | null;
			eventId: string;
			organizationId: string | null;
			hostUserId: string | null;
	  };

/**
 * What a verified body reports. Only a hard bounce ("Permanent") counts,
 * and not one Resend raised for an address already on its suppression list:
 * those "do not count toward your bounce rate" at Resend either. Only our
 * invite emails count, by the tags they were sent with.
 */
export function readReport(rawBody: string): MailReport {
	let parsed: z.infer<typeof webhook>;
	try {
		const result = webhook.safeParse(JSON.parse(rawBody));
		if (!result.success) return { kind: "bad" };
		parsed = result.data;
	} catch {
		return { kind: "bad" };
	}
	const { type, data } = parsed;
	const tags = data?.tags ?? {};
	if (tags.kind === "certificate" || tags.kind === "post_event") {
		const ref = tags.kind === "certificate" ? tags.issue : tags.send;
		if (!uuid.safeParse(ref).success) return { kind: "other", type };
		// Any bounce: a suppressed address wasn't reached either.
		const state =
			type === "email.delivered"
				? "delivered"
				: type === "email.complained"
					? "complained"
					: type === "email.bounced" && data?.bounce?.type === "Permanent"
						? "bounced"
						: null;
		if (!state) return { kind: "other", type };
		return tags.kind === "certificate"
			? { kind: "certificate", issueId: ref as string, state }
			: { kind: "post_event", sendId: ref as string, state };
	}
	let report: "bounce" | "complaint";
	if (type === "email.complained") report = "complaint";
	else if (
		type === "email.bounced" &&
		data?.bounce?.type === "Permanent" &&
		data.bounce.subType !== "Suppressed"
	)
		report = "bounce";
	else return { kind: "other", type };

	if (tags.kind !== "invite" || !uuid.safeParse(tags.event).success)
		return { kind: "other", type };
	const org = tags.org && uuid.safeParse(tags.org).success ? tags.org : null;
	const host =
		tags.host && uuid.safeParse(tags.host).success ? tags.host : null;
	if ((org === null) === (host === null)) return { kind: "other", type };
	return {
		kind: "report",
		report,
		emailId: data?.email_id ?? null,
		eventId: tags.event as string,
		organizationId: org,
		hostUserId: host,
	};
}

/** The tags an invite email is sent with, read back by readReport. */
export function inviteTags(
	eventId: string,
	sender: { organizationId: string } | { hostUserId: string },
): Record<string, string> {
	return "organizationId" in sender
		? { kind: "invite", event: eventId, org: sender.organizationId }
		: { kind: "invite", event: eventId, host: sender.hostUserId };
}
