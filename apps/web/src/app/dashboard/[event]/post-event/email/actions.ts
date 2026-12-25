"use server";

import {
	POST_EMAIL_DEFAULTS,
	POST_EMAIL_KINDS,
	postEmailContent,
	postEmailSubject,
	recordId,
} from "@makemyevent/core";
import type { Prisma } from "@makemyevent/db";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { eventOver } from "@/lib/after-event";
import { asUser } from "@/lib/db";
import { EMAIL_NOT_SET_UP, emailConfigured } from "@/lib/email";
import { masterKey } from "@/lib/pass-token";
import { audienceCount } from "@/lib/post-event-audience";
import {
	eventDetails,
	LATE_MS,
	mailDueAt,
	scheduleEventMail,
	sendPostEventMail,
	testRatingLink,
	unsubscribeLinks,
} from "@/lib/post-event-mail";
import { limited } from "@/lib/rate-limit";
import { actingUser } from "@/lib/require-user";

/**
 * The words of an event's thank-you or sorry email, as the person signed
 * in, under row-level security: those who manage the event. The core
 * schemas check them whole first; the database holds the outline again
 * (post_event_emails migration). Saving the words never sends anything and
 * never turns the email on: `setPostEventSending` does, and the job
 * (lib/post-event-mail.ts) sends.
 */

export type EmailResult = { ok: true } | { ok: false; message: string };

const NOT_ALLOWED =
	"You can't change this event's emails. Ask its owner or an admin for the Organizer role.";
const NOT_FOUND = "That event was not found. Reload the page.";
const NOT_READ = "The email could not be saved. Reload the page and try again.";
const NOT_OVER = "This opens when the event ends.";

const draft = z.object({
	kind: z.enum(POST_EMAIL_KINDS),
	subject: postEmailSubject,
	content: postEmailContent,
});

/** The first thing wrong, said plainly, with where it is. */
function problem(error: z.ZodError): string {
	const issue = error.issues[0];
	if (!issue) return NOT_READ;
	const where = issue.path[0];
	const part =
		where === "subject"
			? "Subject"
			: issue.path[1] === "heading"
				? "Heading"
				: issue.path[1] === "signoff"
					? "Sign-off"
					: issue.path[1] === "button"
						? "Button"
						: issue.path[1] === "paragraphs"
							? "Message"
							: null;
	return part ? `${part}: ${issue.message}` : issue.message;
}

export async function savePostEventEmail(
	eventId: string,
	raw: unknown,
): Promise<EmailResult> {
	const user = await actingUser();
	if (!recordId.safeParse(eventId).success)
		return { ok: false, message: NOT_FOUND };
	const slow = await limited("event.write", { user: user.id });
	if (slow) return { ok: false, message: slow.message };
	const parsed = draft.safeParse(raw);
	if (!parsed.success) return { ok: false, message: problem(parsed.error) };
	const { kind, subject, content } = parsed.data;

	try {
		const result = await asUser(user, async (tx): Promise<EmailResult> => {
			const event = await tx.event.findFirst({
				where: { id: eventId },
				select: { startsAt: true, endsAt: true },
			});
			if (!event) return { ok: false, message: NOT_FOUND };
			const over = eventOver(event);
			if (!over || over > new Date()) return { ok: false, message: NOT_OVER };
			await tx.postEventEmail.upsert({
				where: { eventId_kind: { eventId, kind } },
				create: {
					eventId,
					kind,
					subject,
					content: content as Prisma.InputJsonValue,
				},
				update: { subject, content: content as Prisma.InputJsonValue },
			});
			return { ok: true };
		});
		if (result.ok) {
			revalidatePath("/dashboard/[event]/post-event", "page");
			revalidatePath("/dashboard/[event]/post-event/thank-you", "page");
			revalidatePath("/dashboard/[event]/post-event/sorry", "page");
			revalidatePath("/dashboard/[event]/post-event/sorry", "page");
		}
		return result;
	} catch (error) {
		const text = error instanceof Error ? error.message : "";
		if (/row-level security|permission denied/.test(text))
			return { ok: false, message: NOT_ALLOWED };
		if (/post_event_emails_/.test(text))
			return { ok: false, message: NOT_READ };
		throw error;
	}
}

const NO_KEY =
	"Emails can't be sent on this site yet: it needs TICKET_SIGNING_KEY.";
const NO_ONE = "No one is left to send it to.";

const sendingChoice = z.discriminatedUnion("mode", [
	z.object({ mode: z.literal("off") }),
	z.object({ mode: z.literal("now") }),
	z.object({ mode: z.literal("at"), at: z.iso.datetime({ offset: true }) }),
]);

export type SendingResult =
	| { ok: true; message: string }
	| {
			ok: false;
			message: string;
	  };

function refresh() {
	revalidatePath("/dashboard/[event]/post-event", "page");
	revalidatePath("/dashboard/[event]/post-event/thank-you", "page");
	revalidatePath("/dashboard/[event]/post-event/sorry", "page");
}

/**
 * When the email goes: now, at a time after the event ends, or off. The
 * words saved are the words sent; the page asks for unsaved changes to be
 * saved first. After the first send, "on" means late check-ins get it too,
 * for 30 days, and off stops that.
 */
export async function setPostEventSending(
	eventId: string,
	kindRaw: unknown,
	raw: unknown,
): Promise<SendingResult> {
	const user = await actingUser();
	if (!recordId.safeParse(eventId).success)
		return { ok: false, message: NOT_FOUND };
	const kind = z.enum(POST_EMAIL_KINDS).safeParse(kindRaw);
	const choice = sendingChoice.safeParse(raw);
	if (!kind.success || !choice.success) return { ok: false, message: NOT_READ };
	const slow = await limited("event-mail.send", { user: user.id });
	if (slow) return { ok: false, message: slow.message };
	if (choice.data.mode !== "off" && !emailConfigured())
		return { ok: false, message: EMAIL_NOT_SET_UP };
	if (choice.data.mode !== "off" && !masterKey())
		return { ok: false, message: NO_KEY };

	type Outcome =
		| { ok: false; message: string }
		| { ok: true; message: string; id: string; due: Date | null };
	let outcome: Outcome;
	try {
		outcome = await asUser(user, async (tx): Promise<Outcome> => {
			const event = await tx.event.findFirst({
				where: { id: eventId },
				select: { startsAt: true, endsAt: true, status: true },
			});
			if (!event) return { ok: false, message: NOT_FOUND };
			const now = new Date();
			const over = eventOver(event);
			if (!over || over > now) return { ok: false, message: NOT_OVER };
			let row = await tx.postEventEmail.findUnique({
				where: { eventId_kind: { eventId, kind: kind.data } },
				select: { id: true, firstSentAt: true },
			});
			if (choice.data.mode === "off") {
				if (!row) return { ok: false, message: NOT_READ };
				await tx.postEventEmail.update({
					where: { id: row.id },
					data: { sendAt: null },
					select: { id: true },
				});
				return {
					ok: true,
					message:
						row.firstSentAt && kind.data === "thank_you"
							? "Late sends are off."
							: "Turned off.",
					id: row.id,
					due: null,
				};
			}
			if (event.status !== "published")
				return {
					ok: false,
					message: "Publish the event first: this email goes to its guests.",
				};
			// Never edited: the ready-made words, kept as they go.
			if (!row) {
				const ready = POST_EMAIL_DEFAULTS[kind.data];
				row = await tx.postEventEmail.create({
					data: {
						eventId,
						kind: kind.data,
						subject: ready.subject,
						content: ready.content as Prisma.InputJsonValue,
					},
					select: { id: true, firstSentAt: true },
				});
			}
			if (row.firstSentAt && kind.data === "missed")
				return { ok: false, message: "This email has already gone." };
			if (
				row.firstSentAt &&
				now.getTime() - row.firstSentAt.getTime() >= LATE_MS
			)
				return {
					ok: false,
					message: "Late sends end 30 days after the first send.",
				};
			if (
				!row.firstSentAt &&
				(await audienceCount(tx, eventId, kind.data)) === 0
			)
				return { ok: false, message: NO_ONE };
			let sendAt = now;
			if (choice.data.mode === "at" && !row.firstSentAt) {
				sendAt = new Date(choice.data.at);
				if (sendAt.getTime() <= now.getTime() + 60_000)
					return {
						ok: false,
						message: "Choose a time in the future, or Send now.",
					};
				if (sendAt.getTime() > now.getTime() + 90 * 24 * 60 * 60 * 1000)
					return { ok: false, message: "Choose a time within 90 days." };
			}
			await tx.postEventEmail.update({
				where: { id: row.id },
				data: { sendAt },
				select: { id: true },
			});
			return {
				ok: true,
				message: row.firstSentAt
					? "Late check-ins get it too."
					: choice.data.mode === "now"
						? "Sending now."
						: "Scheduled.",
				id: row.id,
				due: mailDueAt(sendAt, event),
			};
		});
	} catch (error) {
		const text = error instanceof Error ? error.message : "";
		if (/row-level security|permission denied/.test(text))
			return { ok: false, message: NOT_ALLOWED };
		throw error;
	}
	if (!outcome.ok) return outcome;
	refresh();
	if (outcome.due && !(await scheduleEventMail(outcome.id, outcome.due)))
		return {
			ok: false,
			message: "Saved, but the send couldn't be queued. Try again in a minute.",
		};
	return { ok: true, message: outcome.message };
}

/**
 * The thank-you's "Ask for a rating" switch, saved at once. Guests whose
 * email goes after this carry the question (or don't); emails already sent
 * stay as they went.
 */
export async function setAskRating(
	eventId: string,
	raw: unknown,
): Promise<EmailResult> {
	const user = await actingUser();
	if (!recordId.safeParse(eventId).success)
		return { ok: false, message: NOT_FOUND };
	const on = z.boolean().safeParse(raw);
	if (!on.success) return { ok: false, message: NOT_READ };
	const slow = await limited("event.write", { user: user.id });
	if (slow) return { ok: false, message: slow.message };
	try {
		const outcome = await asUser(user, async (tx): Promise<EmailResult> => {
			const event = await tx.event.findFirst({
				where: { id: eventId },
				select: { startsAt: true, endsAt: true },
			});
			if (!event) return { ok: false, message: NOT_FOUND };
			const over = eventOver(event);
			if (!over || over > new Date()) return { ok: false, message: NOT_OVER };
			const row = await tx.postEventEmail.findUnique({
				where: { eventId_kind: { eventId, kind: "thank_you" } },
				select: { id: true },
			});
			if (row)
				await tx.postEventEmail.update({
					where: { id: row.id },
					data: { askRating: on.data },
					select: { id: true },
				});
			else {
				// Never edited: the ready-made words, with the switch.
				const ready = POST_EMAIL_DEFAULTS.thank_you;
				await tx.postEventEmail.create({
					data: {
						eventId,
						kind: "thank_you",
						subject: ready.subject,
						content: ready.content as Prisma.InputJsonValue,
						askRating: on.data,
					},
					select: { id: true },
				});
			}
			return { ok: true };
		});
		if (outcome.ok) refresh();
		return outcome;
	} catch (error) {
		const text = error instanceof Error ? error.message : "";
		if (/row-level security|permission denied/.test(text))
			return { ok: false, message: NOT_ALLOWED };
		throw error;
	}
}

/** The email as it is on screen, sent to me alone, with my own name in it. */
export async function sendPostEventTest(
	eventId: string,
	raw: unknown,
): Promise<SendingResult> {
	const user = await actingUser();
	if (!recordId.safeParse(eventId).success)
		return { ok: false, message: NOT_FOUND };
	const parsed = draft.safeParse(raw);
	if (!parsed.success) return { ok: false, message: problem(parsed.error) };
	const slow = await limited("event-mail.test", { user: user.id });
	if (slow) return { ok: false, message: slow.message };
	const master = masterKey();
	if (!master) return { ok: false, message: NO_KEY };
	if (!emailConfigured()) return { ok: false, message: EMAIL_NOT_SET_UP };
	const to = user.email;
	if (!to)
		return { ok: false, message: "Your account has no email to send to." };

	let found: {
		event: {
			title: string;
			startsAt: Date | null;
			endsAt: Date | null;
			timeZone: string | null;
			logoPath: string | null;
		};
		issuer: string;
		name: string;
		askRating: boolean;
	} | null;
	try {
		found = await asUser(user, async (tx) => {
			const event = await tx.event.findFirst({
				where: { id: eventId },
				select: {
					title: true,
					startsAt: true,
					endsAt: true,
					timeZone: true,
					logoPath: true,
				},
			});
			if (!event) return null;
			// Only those who manage the event write its emails, so only they
			// may send a test of one.
			const [who] = await tx.$queryRaw<
				{ issuer: string | null; manages: boolean }[]
			>`
				SELECT app.certificate_issuer(${eventId}::uuid) AS issuer,
					app.manages_event(${eventId}::uuid) AS manages`;
			if (!who?.manages) return null;
			const [me, saved] = await Promise.all([
				tx.user.findUnique({
					where: { id: user.id },
					select: { displayName: true },
				}),
				tx.postEventEmail.findUnique({
					where: { eventId_kind: { eventId, kind: parsed.data.kind } },
					select: { askRating: true },
				}),
			]);
			return {
				event,
				issuer: who?.issuer ?? "",
				name: me?.displayName ?? "",
				askRating: saved?.askRating ?? false,
			};
		});
	} catch (error) {
		const text = error instanceof Error ? error.message : "";
		if (/row-level security|permission denied/.test(text))
			return { ok: false, message: NOT_ALLOWED };
		throw error;
	}
	if (!found) return { ok: false, message: NOT_ALLOWED };
	const shared = eventDetails(found.event, found.issuer);
	const sent = await sendPostEventMail(eventId, {
		subject: parsed.data.subject,
		content: parsed.data.content,
		values: {
			...shared.values,
			guest_name: found.name.trim() || "Your name",
		},
		eventTitle: found.event.title,
		logoUrl: shared.logoUrl,
		to,
		links: unsubscribeLinks(master, eventId, to),
		test: true,
		// A test's rating links open a page that says it's a test.
		ratingUrl:
			parsed.data.kind === "thank_you" && found.askRating
				? testRatingLink()
				: null,
		idempotencyKey: `post-event-test:${randomUUID()}`,
	});
	return sent.ok
		? { ok: true, message: `Test sent to ${to}.` }
		: { ok: false, message: sent.message };
}
