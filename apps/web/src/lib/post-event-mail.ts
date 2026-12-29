import "server-only";
import {
	type MailValues,
	type PostEmailContent,
	type PostEmailKind,
	postEmailContent,
	postEmailSubject,
} from "@makemyevent/core";
import type { Tx } from "@makemyevent/db";
import { eventOver } from "./after-event";
import { certificateDates } from "./certificates";
import { asEventMail } from "./db";
import { emailConfigured, type SendResult } from "./email";
import { env } from "./env";
import { sendEventEmail } from "./event-email";
import { masterKey } from "./pass-token";
import { client, fromQstash } from "./payment-sync";
import {
	postEmailHtml,
	postEmailSubjectLine,
	postEmailText,
} from "./post-event-mail-html";
import { imageUrl } from "./storage";
import { signFeedback } from "./feedback-token";
import { signUnsubscribe } from "./unsubscribe-token";

/**
 * Sending an event's thank-you and sorry emails
 * (20261228090000_post_event_emails).
 *
 * An email is off while its send_at is empty. Once the organizer sets a
 * time (or presses Send now, which sets it to now), QStash calls
 * /api/event-mail/run for it then, and `runEventMail`:
 *
 *   1. makes one send row for every guest it is for who has none yet:
 *      confirmed and checked in for the thank-you, confirmed and not checked
 *      in for the sorry email, and not unsubscribed from the event;
 *   2. emails each row not yet sent, for as long as one call may run, then
 *      asks QStash to call again for the rest;
 *   3. for the thank-you, calls again every six hours for 30 days after the
 *      first send, for guests checked in late. Turning it off stops that.
 *      The sorry email goes once.
 *
 * Nothing goes before the event ends, whatever the time says, and only for
 * a published event. Every step is safe to run twice: a send is one per
 * guest (a unique index), and an email's idempotency key is its send and
 * attempt.
 *
 * It runs as app_event_mail, which reads only what deciding and filling in
 * need and writes only the send rows and the first send time.
 */

const PATH = "/api/event-mail/run";

/** Late check-ins are sent to for this long after the first send. */
export const LATE_MS = 30 * 24 * 60 * 60 * 1000;
const LATE_EVERY_MS = 6 * 60 * 60 * 1000;
/** One call stops emailing after this and asks for another. */
const RUN_BUDGET_MS = 40_000;
/** Send rows made per call, at most; the next call makes more. */
const ROW_BATCH = 500;
/** A send tried this often and still failing is left as failed. */
export const MAIL_ATTEMPTS_MAX = 3;

export function eventMailRunUrl(): string {
	const origin = (process.env.PAYMENTS_SYNC_ORIGIN || env.appUrl).replace(
		/\/$/,
		"",
	);
	return `${origin}${PATH}`;
}

export function fromQstashEventMail(
	signature: string | null,
	body: string,
): Promise<boolean> {
	return fromQstash(signature, body, eventMailRunUrl());
}

/** Ask QStash to call back for this email a moment after `at`. */
export async function scheduleEventMail(
	emailId: string,
	at: Date,
): Promise<boolean> {
	const qstash = client();
	if (!qstash) {
		console.warn(
			JSON.stringify({ event: "event_mail.not_scheduled", emailId }),
		);
		return false;
	}
	const notBefore = Math.max(
		Math.ceil(at.getTime() / 1000) + 5,
		Math.ceil(Date.now() / 1000),
	);
	try {
		await qstash.publishJSON({
			url: eventMailRunUrl(),
			body: { emailId },
			notBefore,
			retries: 3,
			deduplicationId: `event-mail-run-${emailId}-${notBefore}`,
		});
		return true;
	} catch (error) {
		console.error(
			JSON.stringify({
				event: "event_mail.schedule_failed",
				emailId,
				detail: error instanceof Error ? error.name : "",
			}),
		);
		return false;
	}
}

/** The guest's own rating page, to which ?r=1…5 is added. */
export function ratingLink(
	master: Buffer,
	eventId: string,
	registrationId: string,
): string {
	return `${env.appUrl}/f/${signFeedback(master, eventId, registrationId)}`;
}

/** Where a test email's rating links go: a page that says it's a test. */
export function testRatingLink(): string {
	return `${env.appUrl}/f/test`;
}

/** The guest's two unsubscribe links: the page, and the one-click POST. */
export function unsubscribeLinks(
	master: Buffer,
	eventId: string,
	address: string,
): { page: string; oneClick: string } {
	const token = signUnsubscribe(master, eventId, address);
	return {
		page: `${env.appUrl}/u/${token}`,
		oneClick: `${env.appUrl}/api/unsubscribe/${token}`,
	};
}

export type MailEvent = {
	title: string;
	startsAt: Date | null;
	endsAt: Date | null;
	timeZone: string | null;
	logoPath: string | null;
};

/** The fill-ins every guest shares, and the event's logo. */
export function eventDetails(event: MailEvent, issuer: string) {
	return {
		values: {
			event_title: event.title,
			event_date: certificateDates(event),
			hosted_by: issuer,
		},
		logoUrl: event.logoPath ? imageUrl(`${event.logoPath}-256.webp`) : null,
	};
}

/** One email, to one person, through the event's own mail server if set. */
export function sendPostEventMail(
	eventId: string,
	mail: {
		subject: string;
		content: PostEmailContent;
		values: MailValues;
		eventTitle: string;
		logoUrl: string | null;
		to: string;
		links: { page: string; oneClick: string };
		test: boolean;
		/** The rating question's link, or null to leave it out. */
		ratingUrl: string | null;
		idempotencyKey: string;
		tags?: Record<string, string>;
	},
): Promise<SendResult> {
	const parts = {
		subject: mail.subject,
		content: mail.content,
		values: mail.values,
		eventTitle: mail.eventTitle,
		logoUrl: mail.logoUrl,
		unsubscribeUrl: mail.links.page,
		test: mail.test,
		ratingUrl: mail.ratingUrl,
	};
	return sendEventEmail(eventId, {
		to: mail.to,
		subject: postEmailSubjectLine(parts),
		html: postEmailHtml(parts),
		text: postEmailText(parts),
		idempotencyKey: mail.idempotencyKey,
		unsubscribeUrl: mail.links.oneClick,
		...(mail.tags ? { tags: mail.tags } : {}),
	});
}

type Loaded = {
	id: string;
	eventId: string;
	kind: PostEmailKind;
	subject: string;
	content: PostEmailContent;
	sendAt: Date | null;
	firstSentAt: Date | null;
	/** Ask for a rating (the thank-you only). */
	askRating: boolean;
	event: MailEvent & { status: string; removedAt: Date | null };
	issuer: string;
};

async function load(tx: Tx, emailId: string): Promise<Loaded | null> {
	const row = await tx.postEventEmail.findUnique({
		where: { id: emailId },
		select: {
			id: true,
			eventId: true,
			kind: true,
			subject: true,
			content: true,
			sendAt: true,
			firstSentAt: true,
			askRating: true,
			event: {
				select: {
					title: true,
					status: true,
					// A removed event sends nothing (20270109120000_removed_event_stops_jobs).
					removedAt: true,
					startsAt: true,
					endsAt: true,
					timeZone: true,
					logoPath: true,
				},
			},
		},
	});
	if (!row) return null;
	// Saved through the same schemas; read whole again all the same, so the
	// job never sends words the rules no longer accept.
	const subject = postEmailSubject.safeParse(row.subject);
	const content = postEmailContent.safeParse(row.content);
	if (!subject.success || !content.success) return null;
	const [who] = await tx.$queryRaw<{ issuer: string | null }[]>`
		SELECT app.certificate_issuer(${row.eventId}::uuid) AS issuer`;
	return {
		id: row.id,
		eventId: row.eventId,
		kind: row.kind as PostEmailKind,
		subject: subject.data,
		content: content.data,
		sendAt: row.sendAt,
		firstSentAt: row.firstSentAt,
		askRating: row.askRating && row.kind === "thank_you",
		event: row.event,
		issuer: who?.issuer ?? "",
	};
}

/** When it is due: its time, but never before the event ends. */
export function mailDueAt(
	sendAt: Date | null,
	event: { startsAt: Date | null; endsAt: Date | null },
): Date | null {
	const over = eventOver(event);
	if (!sendAt || !over) return null;
	return sendAt > over ? sendAt : over;
}

/** A send row for every guest it is for who has none; how many. */
async function makeRows(tx: Tx, mail: Loaded): Promise<number> {
	const checkedIn = mail.kind === "thank_you";
	return tx.$executeRaw`
		INSERT INTO post_event_email_sends
			(email_id, event_id, registration_id, address)
		SELECT ${mail.id}::uuid, r.event_id, r.id, r.attendee_email
		FROM registrations r
		WHERE r.event_id = ${mail.eventId}::uuid
			AND r.status = 'confirmed'
			AND char_length(r.attendee_email) BETWEEN 3 AND 320
			AND ${checkedIn} = EXISTS (
				SELECT 1 FROM check_ins c
				WHERE c.registration_id = r.id AND c.event_id = r.event_id)
			AND NOT EXISTS (
				SELECT 1 FROM event_email_optouts o
				WHERE o.event_id = r.event_id
					AND o.address = lower(btrim(r.attendee_email)))
			AND NOT EXISTS (
				SELECT 1 FROM post_event_email_sends s
				WHERE s.email_id = ${mail.id}::uuid AND s.registration_id = r.id)
		ORDER BY r.id
		LIMIT ${ROW_BATCH}
		ON CONFLICT DO NOTHING`;
}

type Unsent = {
	id: string;
	registrationId: string;
	address: string;
	attempts: number;
	name: string;
};

/** The next rows to email: not sent, not given up on, not unsubscribed since. */
function unsent(tx: Tx, emailId: string, take: number): Promise<Unsent[]> {
	return tx.$queryRaw<Unsent[]>`
		SELECT s.id::text AS id, s.registration_id::text AS "registrationId",
			s.address, s.attempts, r.attendee_name AS name
		FROM post_event_email_sends s
		JOIN registrations r
			ON r.id = s.registration_id AND r.event_id = s.event_id
		WHERE s.email_id = ${emailId}::uuid
			AND s.sent_at IS NULL
			AND s.attempts < ${MAIL_ATTEMPTS_MAX}
			AND NOT EXISTS (
				SELECT 1 FROM event_email_optouts o
				WHERE o.event_id = s.event_id
					AND o.address = lower(btrim(s.address)))
		ORDER BY s.created_at, s.id
		LIMIT ${take}`;
}

export type MailRunReport = {
	state: "not_found" | "off" | "not_due" | "ran";
	made: number;
	emailed: number;
	failed: number;
	more: boolean;
};

/** Whatever is due for one email; see the top of this file. */
export async function runEventMail(
	emailId: string,
	now = new Date(),
): Promise<MailRunReport> {
	const nothing = { made: 0, emailed: 0, failed: 0, more: false };
	const master = masterKey();
	if (!master || !emailConfigured()) {
		console.warn(JSON.stringify({ event: "event_mail.not_set_up", emailId }));
		return { state: "not_due", ...nothing };
	}
	const started = Date.now();

	const first = await asEventMail(async (tx) => {
		const mail = await load(tx, emailId);
		if (!mail) return { state: "not_found" as const };
		if (!mail.sendAt) return { state: "off" as const };
		const due = mailDueAt(mail.sendAt, mail.event);
		if (mail.event.status !== "published" || mail.event.removedAt || !due)
			return { state: "not_due" as const };
		if (due > now) return { state: "not_due" as const, due };
		// Late check-ins: the thank-you only. The sorry email goes once, to
		// those not checked in when it is sent.
		const making =
			!mail.firstSentAt ||
			(mail.kind === "thank_you" &&
				now.getTime() - mail.firstSentAt.getTime() < LATE_MS);
		const made = making ? await makeRows(tx, mail) : 0;
		if (!mail.firstSentAt)
			// updateMany: no row comes back, so nothing beyond the role's
			// columns is read.
			await tx.postEventEmail.updateMany({
				where: { id: emailId, firstSentAt: null },
				data: { firstSentAt: now },
			});
		return { state: "ran" as const, mail, made };
	});
	if (first.state === "not_found") return { state: "not_found", ...nothing };
	if (first.state === "off") return { state: "off", ...nothing };
	if (first.state === "not_due") {
		if (first.due) await scheduleEventMail(emailId, first.due);
		return { state: "not_due", ...nothing };
	}

	const { mail } = first;
	const shared = eventDetails(mail.event, mail.issuer);
	let emailed = 0;
	let failed = 0;
	let stopped = false;
	while (!stopped && Date.now() - started < RUN_BUDGET_MS) {
		const batch = await asEventMail((tx) => unsent(tx, emailId, 25));
		if (batch.length === 0) break;
		for (const row of batch) {
			if (Date.now() - started >= RUN_BUDGET_MS) {
				stopped = true;
				break;
			}
			// The switch as it was when this run began; the send row records
			// whether this guest's email carried the question.
			const ratingUrl = mail.askRating
				? ratingLink(master, mail.eventId, row.registrationId)
				: null;
			const result = await sendPostEventMail(mail.eventId, {
				subject: mail.subject,
				content: mail.content,
				values: {
					...shared.values,
					guest_name: row.name.replace(/\s+/g, " ").trim(),
				},
				eventTitle: mail.event.title,
				logoUrl: shared.logoUrl,
				to: row.address,
				links: unsubscribeLinks(master, mail.eventId, row.address),
				test: false,
				ratingUrl,
				idempotencyKey: `post-event:${row.id}:${row.attempts + 1}`,
				tags: { kind: "post_event", send: row.id },
			});
			// Busy or down: this one isn't counted against the guest; the
			// next call tries again.
			if (!result.ok && result.retry) {
				stopped = true;
				break;
			}
			const attempts = row.attempts + 1;
			await asEventMail((tx) =>
				tx.postEventEmailSend.updateMany({
					where: { id: row.id, sentAt: null },
					data: result.ok
						? {
								sentAt: new Date(),
								attempts,
								emailState: "sent",
								withRating: ratingUrl !== null,
							}
						: { attempts },
				}),
			);
			if (result.ok) emailed++;
			else failed++;
		}
	}

	const left = await asEventMail(
		async (tx) => (await unsent(tx, emailId, 1)).length,
	);
	const more = left > 0 || first.made === ROW_BATCH;
	const firstSent = mail.firstSentAt ?? now;
	if (more) await scheduleEventMail(emailId, new Date(Date.now() + 30_000));
	else if (
		mail.kind === "thank_you" &&
		now.getTime() - firstSent.getTime() < LATE_MS
	) {
		// On a six-hour grid, so saving twice doesn't make two callbacks.
		const next = Math.floor(now.getTime() / LATE_EVERY_MS + 1) * LATE_EVERY_MS;
		await scheduleEventMail(emailId, new Date(next));
	}
	return { state: "ran", made: first.made, emailed, failed, more };
}
