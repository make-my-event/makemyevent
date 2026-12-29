import "server-only";
import { answerText, type CertificateDesign } from "@makemyevent/core";
import type { Prisma, Tx } from "@makemyevent/db";
import { audienceWhere } from "./certificate-audience";
import {
	certificateHtml,
	certificateSubject,
	certificateText,
} from "./certificate-email";
import { newCertificateCode, signCertificate } from "./certificate-token";
import {
	type CertificateEvent,
	certificateValues,
	designOf,
	rulesOf,
} from "./certificates";
import { dueAt } from "./after-event";
import { asCertificates } from "./db";
import { emailConfigured, type SendResult } from "./email";
import { env } from "./env";
import { sendEventEmail } from "./event-email";
import { passQuestions } from "./pass";
import { masterKey } from "./pass-token";
import { client, fromQstash } from "./payment-sync";

/**
 * Sending certificates (20261226090000_certificate_issues).
 *
 * A certificate's time comes two hours after its event ends, or at the time
 * the organizer set. QStash calls /api/certificates/run then, for that
 * certificate, and `runCertificate` does what is due:
 *
 *   1. issues one to every guest who matches its rules and has never had
 *      one (a revoked guest isn't given a new one unless reissued), with
 *      the design and every printed word kept as they are now;
 *   2. emails each issued certificate not yet emailed, for as long as one
 *      call may run, then asks QStash to call again for the rest;
 *   3. with "keep sending", calls again every six hours for 30 days, for
 *      guests who come to match later (a late check-in, say).
 *
 * Every step is safe to run twice: an issue is one per guest (a unique
 * index), and an email's idempotency key is its issue and attempt.
 *
 * It runs as app_certificates, which can read only what deciding and
 * printing need and write only issued certificates.
 */

const PATH = "/api/certificates/run";

/** "Keep sending" lasts this long after the first send. */
export const FOLLOW_UP_MS = 30 * 24 * 60 * 60 * 1000;
const FOLLOW_UP_EVERY_MS = 6 * 60 * 60 * 1000;
/** One call stops emailing after this and asks for another. */
const RUN_BUDGET_MS = 40_000;
/** Issued per call, at most; the next call issues more. */
const ISSUE_BATCH = 500;
/** An email tried this often and still failing is reported as failed. */
export const EMAIL_ATTEMPTS_MAX = 3;

export function runUrl(): string {
	const origin = (process.env.PAYMENTS_SYNC_ORIGIN || env.appUrl).replace(
		/\/$/,
		"",
	);
	return `${origin}${PATH}`;
}

export function fromQstashRun(
	signature: string | null,
	body: string,
): Promise<boolean> {
	return fromQstash(signature, body, runUrl());
}

/** Ask QStash to call back for this certificate a moment after `at`. */
export async function scheduleCertificate(
	certificateId: string,
	at: Date,
): Promise<boolean> {
	const qstash = client();
	if (!qstash) {
		console.warn(
			JSON.stringify({ event: "certificates.not_scheduled", certificateId }),
		);
		return false;
	}
	const notBefore = Math.max(
		Math.ceil(at.getTime() / 1000) + 5,
		Math.ceil(Date.now() / 1000),
	);
	try {
		await qstash.publishJSON({
			url: runUrl(),
			body: { certificateId },
			notBefore,
			retries: 3,
			deduplicationId: `certificate-run-${certificateId}-${notBefore}`,
		});
		return true;
	} catch (error) {
		console.error(
			JSON.stringify({
				event: "certificates.schedule_failed",
				certificateId,
				detail: error instanceof Error ? error.name : "",
			}),
		);
		return false;
	}
}

type Loaded = {
	certificate: {
		id: string;
		eventId: string;
		name: string;
		design: CertificateDesign;
		rules: ReturnType<typeof rulesOf>;
		sendMode: string | null;
		sendAt: Date | null;
		followUp: boolean;
		firstSentAt: Date | null;
	};
	event: CertificateEvent & { status: string; removedAt: Date | null };
	issuer: string;
};

async function load(tx: Tx, certificateId: string): Promise<Loaded | null> {
	const row = await tx.certificate.findUnique({
		where: { id: certificateId },
		select: {
			id: true,
			eventId: true,
			name: true,
			imagePath: true,
			imageWidth: true,
			imageHeight: true,
			layers: true,
			match: true,
			rules: true,
			sendMode: true,
			sendAt: true,
			followUp: true,
			firstSentAt: true,
			event: {
				select: {
					title: true,
					status: true,
					// A removed event sends nothing (20270109120000_removed_event_stops_jobs).
					removedAt: true,
					startsAt: true,
					endsAt: true,
					timeZone: true,
					format: true,
					venueName: true,
					venueAddress: true,
				},
			},
		},
	});
	if (!row) return null;
	const [who] = await tx.$queryRaw<{ issuer: string | null }[]>`
		SELECT app.certificate_issuer(${row.eventId}::uuid) AS issuer`;
	return {
		certificate: {
			id: row.id,
			eventId: row.eventId,
			name: row.name,
			design: designOf(row),
			rules: rulesOf(row),
			sendMode: row.sendMode,
			sendAt: row.sendAt,
			followUp: row.followUp,
			firstSentAt: row.firstSentAt,
		},
		event: row.event,
		issuer: who?.issuer ?? "",
	};
}

/** Answers as printed, by registration, for the questions a certificate can show. */
export async function printedAnswers(
	tx: Tx,
	eventId: string,
	registrationIds: string[],
): Promise<Map<string, Record<string, string>>> {
	const out = new Map<string, Record<string, string>>();
	if (registrationIds.length === 0) return out;
	const questions = await passQuestions(tx, eventId);
	if (questions.length === 0) return out;
	const byId = new Map(questions.map((q) => [q.id, q]));
	const rows = await tx.registrationAnswer.findMany({
		where: {
			eventId,
			registrationId: { in: registrationIds },
			fieldId: { in: questions.map((q) => q.id) },
		},
		select: {
			registrationId: true,
			fieldId: true,
			value: true,
			otherText: true,
		},
	});
	for (const a of rows) {
		const field = byId.get(a.fieldId);
		if (!field) continue;
		const mine = out.get(a.registrationId) ?? {};
		mine[a.fieldId] = answerText(field, a.value as never, a.otherText);
		out.set(a.registrationId, mine);
	}
	return out;
}

/** Issues to every matching guest who has never had one; how many. */
async function issueNew(tx: Tx, loaded: Loaded): Promise<number> {
	const { certificate, event, issuer } = loaded;
	const where = audienceWhere(certificate.eventId, certificate.rules);
	const guests = await tx.$queryRaw<
		{
			id: string;
			name: string;
			email: string;
			team: string | null;
			ticket: string;
		}[]
	>`
		SELECT r.id::text AS id, r.attendee_name AS name,
			r.attendee_email AS email, r.team_name AS team, t.name AS ticket
		FROM registrations r
		JOIN ticket_types t
			ON t.id = r.ticket_type_id AND t.event_id = r.event_id
		WHERE ${where}
			AND NOT EXISTS (
				SELECT 1 FROM certificate_issues i
				WHERE i.certificate_id = ${certificate.id}::uuid
					AND i.registration_id = r.id)
		ORDER BY r.attendee_name, r.id
		LIMIT ${ISSUE_BATCH}`;
	if (guests.length === 0) return 0;
	const answers = await printedAnswers(
		tx,
		certificate.eventId,
		guests.map((g) => g.id),
	);
	const now = new Date();
	const made = await tx.certificateIssue.createMany({
		data: guests.map((g) => {
			const code = newCertificateCode();
			return {
				certificateId: certificate.id,
				eventId: certificate.eventId,
				registrationId: g.id,
				code,
				name: g.name.replace(/\s+/g, " ").trim(),
				email: g.email,
				design: certificate.design as unknown as Prisma.InputJsonValue,
				printed: certificateValues({
					event,
					issuer,
					code,
					issuedAt: now,
					guest: {
						name: g.name,
						teamName: g.team,
						ticketName: g.ticket,
						answers: answers.get(g.id) ?? {},
					},
				}) as unknown as Prisma.InputJsonValue,
			};
		}),
		// A run alongside this one issued some already; a clashing ID waits
		// for the next run.
		skipDuplicates: true,
	});
	return made.count;
}

export type IssueToEmail = {
	id: string;
	name: string;
	email: string;
	emailAttempts: number;
	isTest: boolean;
};

/** One issued certificate, emailed. */
export async function emailIssue(
	master: Buffer,
	eventId: string,
	details: { certificateName: string; eventTitle: string; issuer: string },
	issue: IssueToEmail,
): Promise<SendResult> {
	const url = `${env.appUrl}/c/${signCertificate(master, issue.id)}`;
	const content = {
		guestName: issue.name,
		certificateName: details.certificateName,
		eventTitle: details.eventTitle,
		issuer: details.issuer,
		url,
		test: issue.isTest,
	};
	return sendEventEmail(eventId, {
		to: issue.email,
		subject: certificateSubject(content),
		html: certificateHtml(content),
		text: certificateText(content),
		idempotencyKey: `certificate:${issue.id}:${issue.emailAttempts + 1}`,
		tags: { kind: "certificate", issue: issue.id },
	});
}

export type RunReport = {
	state: "not_found" | "not_due" | "no_design" | "ran";
	issued: number;
	emailed: number;
	failed: number;
	more: boolean;
};

/** Whatever is due for one certificate; see the top of this file. */
export async function runCertificate(
	certificateId: string,
	now = new Date(),
): Promise<RunReport> {
	const nothing = { issued: 0, emailed: 0, failed: 0, more: false };
	const master = masterKey();
	if (!master || !emailConfigured()) {
		console.warn(
			JSON.stringify({ event: "certificates.not_set_up", certificateId }),
		);
		return { state: "not_due", ...nothing };
	}
	const started = Date.now();

	const first = await asCertificates(async (tx) => {
		const loaded = await load(tx, certificateId);
		if (!loaded) return { state: "not_found" as const };
		const due = dueAt(loaded.certificate, loaded.event);
		if (loaded.event.status !== "published" || loaded.event.removedAt || !due)
			return { state: "not_due" as const, loaded };
		if (due > now) return { state: "not_due" as const, loaded, due };
		if (!loaded.certificate.design.image)
			return { state: "no_design" as const, loaded };
		const { firstSentAt, followUp } = loaded.certificate;
		const issuing =
			!firstSentAt ||
			(followUp && now.getTime() - firstSentAt.getTime() < FOLLOW_UP_MS);
		const issued = issuing ? await issueNew(tx, loaded) : 0;
		if (!firstSentAt)
			// updateMany: no row comes back, so nothing beyond the role's
			// columns is read.
			await tx.certificate.updateMany({
				where: { id: certificateId, firstSentAt: null },
				data: { firstSentAt: now },
			});
		return { state: "ran" as const, loaded, issued };
	});
	if (first.state === "not_found") return { state: "not_found", ...nothing };
	if (first.state === "not_due") {
		if (first.due) await scheduleCertificate(certificateId, first.due);
		return { state: "not_due", ...nothing };
	}
	if (first.state === "no_design") return { state: "no_design", ...nothing };

	const { certificate, event, issuer } = first.loaded;
	const details = {
		certificateName: certificate.name,
		eventTitle: event.title,
		issuer,
	};
	let emailed = 0;
	let failed = 0;
	let stopped = false;
	while (!stopped && Date.now() - started < RUN_BUDGET_MS) {
		const batch = await asCertificates((tx) =>
			tx.certificateIssue.findMany({
				where: {
					certificateId,
					emailedAt: null,
					revokedAt: null,
					isTest: false,
					emailAttempts: { lt: EMAIL_ATTEMPTS_MAX },
				},
				orderBy: { issuedAt: "asc" },
				take: 25,
				select: {
					id: true,
					name: true,
					email: true,
					emailAttempts: true,
					isTest: true,
				},
			}),
		);
		if (batch.length === 0) break;
		for (const issue of batch) {
			if (Date.now() - started >= RUN_BUDGET_MS) {
				stopped = true;
				break;
			}
			const result = await emailIssue(
				master,
				certificate.eventId,
				details,
				issue,
			);
			// Busy or down: this one isn't counted against the guest; the
			// next call tries again.
			if (!result.ok && result.retry) {
				stopped = true;
				break;
			}
			const attempts = issue.emailAttempts + 1;
			await asCertificates((tx) =>
				tx.certificateIssue.updateMany({
					where: { id: issue.id, emailedAt: null },
					data: result.ok
						? {
								emailedAt: new Date(),
								emailAttempts: attempts,
								emailState: "sent",
							}
						: {
								emailAttempts: attempts,
								...(attempts >= EMAIL_ATTEMPTS_MAX
									? { emailState: "failed" }
									: {}),
							},
				}),
			);
			if (result.ok) emailed++;
			else failed++;
		}
	}

	const left = await asCertificates((tx) =>
		tx.certificateIssue.count({
			where: {
				certificateId,
				emailedAt: null,
				revokedAt: null,
				isTest: false,
				emailAttempts: { lt: EMAIL_ATTEMPTS_MAX },
			},
		}),
	);
	const more = left > 0 || first.issued === ISSUE_BATCH;
	const firstSent = certificate.firstSentAt ?? now;
	if (more)
		await scheduleCertificate(certificateId, new Date(Date.now() + 30_000));
	else if (
		certificate.followUp &&
		now.getTime() - firstSent.getTime() < FOLLOW_UP_MS
	) {
		// On a six-hour grid, so saving twice doesn't make two callbacks.
		const next =
			Math.floor(now.getTime() / FOLLOW_UP_EVERY_MS + 1) * FOLLOW_UP_EVERY_MS;
		await scheduleCertificate(certificateId, new Date(next));
	}
	return { state: "ran", issued: first.issued, emailed, failed, more };
}
