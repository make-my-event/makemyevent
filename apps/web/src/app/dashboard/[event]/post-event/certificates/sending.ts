"use server";

import { recordId } from "@makemyevent/core";
import type { Prisma, Tx } from "@makemyevent/db";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { dueAt, eventOver } from "@/lib/after-event";
import {
	emailIssue,
	FOLLOW_UP_MS,
	printedAnswers,
	runCertificate,
	scheduleCertificate,
} from "@/lib/certificate-send";
import {
	type IssueRow,
	type IssueStats,
	issueRows,
	issueStats,
	NO_STATS,
	type NameFixRow,
	nameFixRows,
} from "@/lib/certificate-report";
import { newCertificateCode } from "@/lib/certificate-token";
import {
	CERT_DESIGN_SELECT,
	type CertificateEvent,
	certificateValues,
	designOf,
} from "@/lib/certificates";
import { asUser } from "@/lib/db";
import { EMAIL_NOT_SET_UP, emailConfigured } from "@/lib/email";
import { masterKey } from "@/lib/pass-token";
import { limited } from "@/lib/rate-limit";
import { actingUser } from "@/lib/require-user";

/**
 * Sending an event's certificates, as the person signed in, under row-level
 * security: when it goes, a test to me, and, once sent, emailing one again,
 * revoking it or reissuing it. The sending itself is the job's
 * (lib/certificate-send.ts); these only set it up and handle one guest.
 */

export type SendingResult =
	| { ok: true; message: string }
	| { ok: false; message: string };

const NOT_FOUND = "That certificate was not found. Reload the page.";
const NOT_ALLOWED =
	"You can't send this event's certificates. Ask its owner or an admin for the Organizer role.";
const NO_KEY =
	"Certificates can't be sent on this site yet: it needs TICKET_SIGNING_KEY.";
const NO_DESIGN = "Upload a design first.";
/** One email per certificate per minute, however often it is asked for. */
const RESEND_GAP_MS = 60_000;
/** A time set more than this far ahead is surely a mistake. */
const AT_MAX_MS = 365 * 24 * 60 * 60 * 1000;

function refresh() {
	revalidatePath("/dashboard/[event]/post-event", "page");
	revalidatePath("/dashboard/[event]/post-event/certificates", "page");
}

function denied(error: unknown): SendingResult | null {
	const text = error instanceof Error ? error.message : "";
	return /row-level security|permission denied/.test(text)
		? { ok: false, message: NOT_ALLOWED }
		: null;
}

async function ready(
	ids: string[],
	limit: "event.write" | "certificates.test" | "certificates.resend",
) {
	const user = await actingUser();
	if (!ids.every((id) => recordId.safeParse(id).success))
		return { ok: false as const, message: NOT_FOUND };
	const slow = await limited(limit, { user: user.id });
	if (slow) return { ok: false as const, message: slow.message };
	return { ok: true as const, user };
}

const EVENT_SELECT = {
	title: true,
	status: true,
	startsAt: true,
	endsAt: true,
	timeZone: true,
	format: true,
	venueName: true,
	venueAddress: true,
} as const;

async function issuerOf(tx: Tx, eventId: string): Promise<string> {
	const [row] = await tx.$queryRaw<{ issuer: string | null }[]>`
		SELECT app.certificate_issuer(${eventId}::uuid) AS issuer`;
	return row?.issuer ?? "";
}

const choice = z.object({
	mode: z.enum(["after_end", "at", "now"]),
	at: z.iso.datetime({ offset: true }).nullable(),
	followUp: z.boolean(),
});
export type SendingChoice = z.infer<typeof choice>;

/**
 * When a certificate goes: two hours after the event ends, at a time, or
 * now (once the event has ended), and whether guests who match later get
 * theirs too. Once sent, only "keep sending" can change.
 */
export async function saveCertificateSending(
	eventId: string,
	id: string,
	raw: unknown,
): Promise<SendingResult> {
	const check = await ready([eventId, id], "event.write");
	if (!check.ok) return check;
	const parsed = choice.safeParse(raw);
	if (!parsed.success)
		return { ok: false, message: "Choose when it is sent, then try again." };
	const wanted = parsed.data;
	const now = new Date();

	type Outcome =
		| { kind: "refused"; message: string }
		| { kind: "follow_up"; check: boolean }
		| { kind: "set"; due: Date | null; now: boolean };
	let outcome: Outcome;
	try {
		outcome = await asUser(check.user, async (tx): Promise<Outcome> => {
			const row = await tx.certificate.findFirst({
				where: { id, eventId },
				select: {
					imagePath: true,
					firstSentAt: true,
					event: { select: EVENT_SELECT },
				},
			});
			if (!row) return { kind: "refused", message: NOT_FOUND };
			if (row.firstSentAt) {
				await tx.certificate.updateMany({
					where: { id, eventId },
					data: { followUp: wanted.followUp },
				});
				return {
					kind: "follow_up",
					// Turned on within the 30 days: look for new guests now.
					check:
						wanted.followUp &&
						now.getTime() - row.firstSentAt.getTime() < FOLLOW_UP_MS,
				};
			}
			if (!row.imagePath) return { kind: "refused", message: NO_DESIGN };
			if (row.event.status !== "published")
				return {
					kind: "refused",
					message: "Publish the event first: certificates go to its guests.",
				};
			const over = eventOver(row.event);
			let sendMode: "after_end" | "at";
			let sendAt: Date | null = null;
			if (wanted.mode === "now") {
				if (!over || over > now)
					return {
						kind: "refused",
						message: "Send now opens once the event has ended.",
					};
				sendMode = "at";
				sendAt = now;
			} else if (wanted.mode === "at") {
				const at = wanted.at ? new Date(wanted.at) : null;
				if (!at || Number.isNaN(at.getTime()) || at <= now)
					return { kind: "refused", message: "Choose a time in the future." };
				if (!over)
					return {
						kind: "refused",
						message:
							"Set the event's date first: certificates go after it ends.",
					};
				if (at < over)
					return {
						kind: "refused",
						message: "Choose a time after the event ends.",
					};
				if (at.getTime() - now.getTime() > AT_MAX_MS)
					return {
						kind: "refused",
						message: "Choose a time within the next year.",
					};
				sendMode = "at";
				sendAt = at;
			} else {
				if (!over)
					return {
						kind: "refused",
						message: "Set the event's date first, or choose a time.",
					};
				sendMode = "after_end";
			}
			await tx.certificate.updateMany({
				where: { id, eventId, firstSentAt: null },
				data: { sendMode, sendAt, followUp: wanted.followUp },
			});
			return {
				kind: "set",
				due: dueAt({ sendMode, sendAt }, row.event),
				now: wanted.mode === "now",
			};
		});
	} catch (error) {
		const result = denied(error);
		if (result) return result;
		throw error;
	}
	if (outcome.kind === "refused")
		return { ok: false, message: outcome.message };
	refresh();
	if (outcome.kind === "follow_up") {
		if (outcome.check) await scheduleCertificate(id, now);
		return {
			ok: true,
			message: wanted.followUp
				? "Guests who qualify later will get theirs too."
				: "Only guests who qualified at the first send get one.",
		};
	}
	if (outcome.now || (outcome.due && outcome.due <= now)) {
		// After the answer: the job issues and emails, and asks QStash to
		// carry on if there are more than one call can send.
		after(() => runCertificate(id).catch(() => undefined));
		return { ok: true, message: "Sending now." };
	}
	if (outcome.due) await scheduleCertificate(id, outcome.due);
	return { ok: true, message: "Scheduled." };
}

/** Takes a scheduled send back, before it has gone. */
export async function cancelCertificateSending(
	eventId: string,
	id: string,
): Promise<SendingResult> {
	const check = await ready([eventId, id], "event.write");
	if (!check.ok) return check;
	try {
		const { count } = await asUser(check.user, (tx) =>
			tx.certificate.updateMany({
				where: { id, eventId, firstSentAt: null },
				data: { sendMode: null, sendAt: null },
			}),
		);
		if (count === 0)
			return {
				ok: false,
				message: "It was already sent. Reload the page to see the report.",
			};
	} catch (error) {
		const result = denied(error);
		if (result) return result;
		throw error;
	}
	refresh();
	return { ok: true, message: "Not scheduled." };
}

/** The certificate, emailed to me alone, with my own name on it. */
export async function sendCertificateTest(
	eventId: string,
	id: string,
): Promise<SendingResult> {
	const check = await ready([eventId, id], "certificates.test");
	if (!check.ok) return check;
	const master = masterKey();
	if (!master) return { ok: false, message: NO_KEY };
	if (!emailConfigured()) return { ok: false, message: EMAIL_NOT_SET_UP };
	const email = check.user.email;
	if (!email)
		return { ok: false, message: "Your account has no email to send to." };

	let made:
		| { kind: "refused"; message: string }
		| {
				kind: "made";
				issue: { id: string; name: string };
				certificateName: string;
				eventTitle: string;
				issuer: string;
		  };
	try {
		made = await asUser(check.user, async (tx) => {
			const row = await tx.certificate.findFirst({
				where: { id, eventId },
				select: {
					name: true,
					...CERT_DESIGN_SELECT,
					event: { select: EVENT_SELECT },
				},
			});
			if (!row) return { kind: "refused" as const, message: NOT_FOUND };
			const design = designOf(row);
			if (!design.image)
				return { kind: "refused" as const, message: NO_DESIGN };
			const me = await tx.user.findUnique({
				where: { id: check.user.id },
				select: { displayName: true },
			});
			const ticket = await tx.ticketType.findFirst({
				where: { eventId },
				orderBy: [{ position: "asc" }, { createdAt: "asc" }],
				select: { name: true },
			});
			const issuer = await issuerOf(tx, eventId);
			const name = (me?.displayName ?? "").trim() || "Your name";
			const code = newCertificateCode();
			// One test at a time: the last one's link stops working.
			await tx.certificateIssue.deleteMany({
				where: { certificateId: id, isTest: true },
			});
			const issue = await tx.certificateIssue.create({
				data: {
					certificateId: id,
					eventId,
					isTest: true,
					code,
					name,
					email,
					design: design as unknown as Prisma.InputJsonValue,
					printed: certificateValues({
						event: row.event as CertificateEvent,
						issuer,
						code,
						issuedAt: new Date(),
						guest: {
							name,
							teamName: null,
							ticketName: ticket?.name ?? "",
							answers: {},
						},
					}) as unknown as Prisma.InputJsonValue,
				},
				select: { id: true, name: true },
			});
			return {
				kind: "made" as const,
				issue,
				certificateName: row.name,
				eventTitle: row.event.title,
				issuer,
			};
		});
	} catch (error) {
		const result = denied(error);
		if (result) return result;
		throw error;
	}
	if (made.kind === "refused") return { ok: false, message: made.message };
	const sent = await emailIssue(
		master,
		eventId,
		{
			certificateName: made.certificateName,
			eventTitle: made.eventTitle,
			issuer: made.issuer,
		},
		{ ...made.issue, email, emailAttempts: 0, isTest: true },
	);
	if (!sent.ok) return { ok: false, message: sent.message };
	await asUser(check.user, (tx) =>
		tx.certificateIssue.updateMany({
			where: { id: made.issue.id },
			data: { emailedAt: new Date(), emailAttempts: 1, emailState: "sent" },
		}),
	);
	return { ok: true, message: `Test sent to ${email}.` };
}

/** One guest's certificate, emailed again: the same link. */
export async function resendCertificate(
	eventId: string,
	issueId: string,
): Promise<SendingResult> {
	const check = await ready([eventId, issueId], "certificates.resend");
	if (!check.ok) return check;
	const master = masterKey();
	if (!master) return { ok: false, message: NO_KEY };
	if (!emailConfigured()) return { ok: false, message: EMAIL_NOT_SET_UP };
	const loaded = await asUser(check.user, async (tx) => {
		const issue = await tx.certificateIssue.findFirst({
			where: { id: issueId, eventId, isTest: false },
			select: {
				id: true,
				name: true,
				email: true,
				emailAttempts: true,
				emailedAt: true,
				revokedAt: true,
				certificate: { select: { name: true } },
			},
		});
		if (!issue) return null;
		const event = await tx.event.findUniqueOrThrow({
			where: { id: eventId },
			select: { title: true },
		});
		return { issue, event, issuer: await issuerOf(tx, eventId) };
	});
	if (!loaded) return { ok: false, message: NOT_FOUND };
	const { issue } = loaded;
	if (issue.revokedAt)
		return { ok: false, message: "A revoked certificate isn't emailed." };
	if (issue.emailedAt && Date.now() - issue.emailedAt.getTime() < RESEND_GAP_MS)
		return { ok: false, message: "It was emailed less than a minute ago." };
	if (issue.emailAttempts >= 10)
		return {
			ok: false,
			message: "It was emailed 10 times already. Share its link instead.",
		};
	const sent = await emailIssue(
		master,
		eventId,
		{
			certificateName: issue.certificate.name,
			eventTitle: loaded.event.title,
			issuer: loaded.issuer,
		},
		{ ...issue, isTest: false },
	);
	if (!sent.ok) return { ok: false, message: sent.message };
	await asUser(check.user, (tx) =>
		tx.certificateIssue.updateMany({
			where: { id: issue.id, eventId },
			data: {
				emailedAt: new Date(),
				emailAttempts: Math.min(issue.emailAttempts + 1, 10),
				emailState: "sent",
			},
		}),
	);
	refresh();
	return { ok: true, message: `Emailed to ${issue.name} again.` };
}

/**
 * One guest's certificate, revoked: its page says so, with no downloads.
 * "Keep sending" won't give them another; reissue does.
 */
export async function revokeCertificate(
	eventId: string,
	issueId: string,
): Promise<SendingResult> {
	const check = await ready([eventId, issueId], "event.write");
	if (!check.ok) return check;
	try {
		const { count } = await asUser(check.user, (tx) =>
			tx.certificateIssue.updateMany({
				where: { id: issueId, eventId, isTest: false, revokedAt: null },
				data: { revokedAt: new Date() },
			}),
		);
		if (count === 0) return { ok: false, message: NOT_FOUND };
	} catch (error) {
		const result = denied(error);
		if (result) return result;
		throw error;
	}
	refresh();
	return { ok: true, message: "Revoked." };
}

/**
 * One guest's certificate, issued again with the design and their details
 * as they are now, and emailed; the old one is revoked.
 */
export async function reissueCertificate(
	eventId: string,
	issueId: string,
): Promise<SendingResult> {
	const check = await ready([eventId, issueId], "certificates.resend");
	if (!check.ok) return check;
	const master = masterKey();
	if (!master) return { ok: false, message: NO_KEY };
	if (!emailConfigured()) return { ok: false, message: EMAIL_NOT_SET_UP };

	type Made =
		| { kind: "refused"; message: string }
		| {
				kind: "made";
				issue: { id: string; name: string; email: string };
				certificateName: string;
				eventTitle: string;
				issuer: string;
		  };
	let made: Made;
	try {
		made = await asUser(check.user, async (tx): Promise<Made> => {
			const old = await tx.certificateIssue.findFirst({
				where: { id: issueId, eventId, isTest: false },
				select: {
					registrationId: true,
					certificate: {
						select: {
							id: true,
							name: true,
							...CERT_DESIGN_SELECT,
							event: { select: EVENT_SELECT },
						},
					},
					registration: {
						select: {
							attendeeName: true,
							attendeeEmail: true,
							teamName: true,
							ticketType: { select: { name: true } },
						},
					},
				},
			});
			if (!old?.registrationId || !old.registration)
				return { kind: "refused", message: NOT_FOUND };
			const certificate = old.certificate;
			const design = designOf(certificate);
			if (!design.image) return { kind: "refused", message: NO_DESIGN };
			const guest = old.registration;
			const issuer = await issuerOf(tx, eventId);
			const answers = await printedAnswers(tx, eventId, [old.registrationId]);
			await tx.certificateIssue.updateMany({
				where: { id: issueId, eventId, revokedAt: null },
				data: { revokedAt: new Date() },
			});
			const code = newCertificateCode();
			const name = guest.attendeeName.replace(/\s+/g, " ").trim();
			const issue = await tx.certificateIssue.create({
				data: {
					certificateId: certificate.id,
					eventId,
					registrationId: old.registrationId,
					code,
					name,
					email: guest.attendeeEmail,
					design: design as unknown as Prisma.InputJsonValue,
					printed: certificateValues({
						event: certificate.event as CertificateEvent,
						issuer,
						code,
						issuedAt: new Date(),
						guest: {
							name: guest.attendeeName,
							teamName: guest.teamName,
							ticketName: guest.ticketType.name,
							answers: answers.get(old.registrationId) ?? {},
						},
					}) as unknown as Prisma.InputJsonValue,
				},
				select: { id: true, name: true, email: true },
			});
			return {
				kind: "made",
				issue,
				certificateName: certificate.name,
				eventTitle: certificate.event.title,
				issuer,
			};
		});
	} catch (error) {
		const result = denied(error);
		if (result) return result;
		if (
			error instanceof Error &&
			/certificate_issues_one_standing/.test(error.message)
		)
			return { ok: false, message: "It was just reissued. Reload the page." };
		throw error;
	}
	if (made.kind === "refused") return { ok: false, message: made.message };
	refresh();
	const sent = await emailIssue(
		master,
		eventId,
		{
			certificateName: made.certificateName,
			eventTitle: made.eventTitle,
			issuer: made.issuer,
		},
		{ ...made.issue, emailAttempts: 0, isTest: false },
	);
	await asUser(check.user, (tx) =>
		tx.certificateIssue.updateMany({
			where: { id: made.issue.id, eventId },
			data: sent.ok
				? { emailedAt: new Date(), emailAttempts: 1, emailState: "sent" }
				: { emailAttempts: 1 },
		}),
	);
	return sent.ok
		? { ok: true, message: `Reissued and emailed to ${made.issue.name}.` }
		: {
				ok: true,
				message: `Reissued, but the email didn't go: ${sent.message} Try Email again.`,
			};
}

export type IssueList = {
	rows: IssueRow[];
	total: number;
	fixes: NameFixRow[];
	stats: IssueStats;
};

/** The open certificate's report, when another is opened on the page. */
export async function certificateIssues(
	eventId: string,
	id: string,
): Promise<IssueList | null> {
	const user = await actingUser();
	if (!recordId.safeParse(eventId).success || !recordId.safeParse(id).success)
		return null;
	return asUser(user, async (tx) => {
		const list = await issueRows(tx, eventId, id, masterKey());
		const fixes = await nameFixRows(tx, eventId, id);
		const stats = (await issueStats(tx, eventId)).get(id) ?? NO_STATS;
		return { ...list, fixes, stats };
	});
}
