"use server";

import { formatRupees, REVIEW_REASON_MAX, recordId } from "@makemyevent/core";
import { revalidatePath } from "next/cache";
import { sendApplicationEmail } from "@/lib/application-mail";
import { asPayments, asUser } from "@/lib/db";
import { EMAIL_NOT_SET_UP, emailConfigured } from "@/lib/email";
import { sendEventEmail } from "@/lib/event-email";
import { env } from "@/lib/env";
import { emailPasses, PASS_MAIL_EVENT } from "@/lib/pass-mail";
import { masterKey, signView } from "@/lib/pass-token";
import { limited } from "@/lib/rate-limit";
import { actingUser } from "@/lib/require-user";
import { offerWhen } from "@/lib/waitlist";
import { offerHtml, offerSubject, offerText } from "@/lib/waitlist-offer-email";

/**
 * Accepting and rejecting applications for a ticket that needs approval
 * (scratch/approval-plan.md). The database decides everything
 * (app.review_registration): who may, whether the application is still
 * pending, whether a place is free; every decision goes in the history.
 *
 * Accepted, free: confirmed, and their pass is emailed. Accepted, paid: a
 * place held for them for the ticket's offer hours, and a link to pay is
 * emailed, through the waiting list's offer checkout. Rejected: emailed the
 * reason, if one was given, and the link to change their answers when they
 * may apply again; their page shows the same.
 */

export type ReviewDecision =
	| { accept: true }
	| { accept: false; reason: string; allowResubmit: boolean };

export type ReviewResult =
	| { ok: true; emailNote?: string }
	| { ok: false; message: string };

/** The most guests one bulk review takes: a page of the list. */
const BULK_REVIEWS = 50;

const NOT_ALLOWED = "You can't review guests for this event.";

type Reviewed = {
	outcome: "confirmed" | "offered" | "rejected";
	registration_id: string;
	event_id: string;
	ticket_code: string;
	attendee_name: string;
	attendee_email: string;
	ticket_name: string;
	price_minor: bigint;
	offer_expires_at: Date | null;
};

function refusal(error: unknown): string | null {
	const text = error instanceof Error ? error.message : "";
	if (/ticket full/.test(text))
		return "This ticket is full. Raise its limit on Tickets to accept more.";
	if (/event full/.test(text))
		return "The event is full. Raise its limit on Event Page to accept more.";
	if (/review: not pending/.test(text))
		return "Someone already decided this application. Reload to see it.";
	if (/review: event closed/.test(text))
		return "Applications can be accepted only while the event is published.";
	if (/review: bad input/.test(text))
		return `Keep the reason under ${REVIEW_REASON_MAX} characters.`;
	if (/not allowed|permission denied|row-level security/.test(text))
		return NOT_ALLOWED;
	return null;
}

/** One decision, as the person signed in. */
async function decide(
	userId: Awaited<ReturnType<typeof actingUser>>,
	eventId: string,
	registrationId: string,
	decision: ReviewDecision,
): Promise<{ ok: true; row: Reviewed } | { ok: false; message: string }> {
	try {
		const rows = await asUser(
			userId,
			(tx) => tx.$queryRaw<Reviewed[]>`
				SELECT * FROM app.review_registration(
					${registrationId}::uuid,
					${decision.accept},
					${decision.accept ? null : decision.reason.trim() || null},
					${decision.accept ? false : decision.allowResubmit})`,
		);
		const row = rows[0];
		if (!row || row.event_id !== eventId)
			return { ok: false, message: NOT_ALLOWED };
		return { ok: true, row };
	} catch (error) {
		const message = refusal(error);
		if (message) return { ok: false, message };
		throw error;
	}
}

/** Tells an accepted guest: their pass, or the link to pay. Never throws. */
async function tellAccepted(
	userId: Awaited<ReturnType<typeof actingUser>>,
	eventId: string,
	row: Reviewed,
): Promise<{ ok: boolean; note?: string }> {
	const master = masterKey();
	if (!master || !emailConfigured())
		return { ok: false, note: EMAIL_NOT_SET_UP };
	try {
		const event = await asUser(userId, (tx) =>
			tx.event.findUnique({
				where: { id: eventId },
				select: { ...PASS_MAIL_EVENT },
			}),
		);
		if (!event) return { ok: false };
		if (row.outcome === "confirmed") {
			const sent = await emailPasses(
				master,
				{ ...event, id: eventId },
				{
					attendeeName: row.attendee_name,
					attendeeEmail: row.attendee_email,
					ticketName: row.ticket_name,
				},
				[{ id: row.registration_id, ticketCode: row.ticket_code }],
			);
			return { ok: sent.ok };
		}
		if (row.outcome !== "offered" || !row.offer_expires_at) return { ok: true };
		const slow = await limited("waitlist.offer_email", {
			email: row.attendee_email,
		});
		if (slow) return { ok: false };
		const url = `${env.appUrl}/t/${signView(master, {
			eventId,
			registrationId: row.registration_id,
			version: event.ticketKeyVersion,
		})}`;
		const details = {
			eventTitle: event.title,
			ticketName: row.ticket_name,
			when: event.startsAt ? offerWhen(event.startsAt, event.timeZone) : null,
			until: offerWhen(row.offer_expires_at, event.timeZone),
			price: formatRupees(row.price_minor),
			url,
			accepted: true,
		};
		const sent = await sendEventEmail(eventId, {
			to: row.attendee_email,
			subject: offerSubject(details),
			html: offerHtml(details),
			text: offerText(details),
			idempotencyKey: `approval-offer:${row.registration_id}:${row.offer_expires_at.getTime()}`,
		});
		if (!sent.ok) return { ok: false };
		await asPayments(
			(tx) =>
				tx.$executeRaw`SELECT app.mark_offer_sent(${row.registration_id}::uuid)`,
		).catch(() => undefined);
		return { ok: true };
	} catch {
		return { ok: false };
	}
}

/** Emails a rejected guest the decision (application-email.ts). */
async function tellRejected(
	userId: Awaited<ReturnType<typeof actingUser>>,
	eventId: string,
	row: Reviewed,
	decision: Extract<ReviewDecision, { accept: false }>,
): Promise<{ ok: boolean; note?: string }> {
	if (!masterKey() || !emailConfigured())
		return { ok: false, note: EMAIL_NOT_SET_UP };
	const event = await asUser(userId, (tx) =>
		tx.event.findUnique({
			where: { id: eventId },
			select: {
				title: true,
				startsAt: true,
				timeZone: true,
				ticketKeyVersion: true,
			},
		}),
	).catch(() => null);
	if (!event) return { ok: false };
	const ok = await sendApplicationEmail({
		event: { ...event, id: eventId },
		registrationId: row.registration_id,
		to: row.attendee_email,
		ticketName: row.ticket_name,
		kind: "rejected",
		reason: decision.reason.trim() || null,
		resubmit: decision.allowResubmit,
		idempotencyKey: `application-rejected:${row.registration_id}:${Date.now()}`,
	});
	return { ok };
}

/** Accepts or rejects one application. */
export async function reviewGuest(
	eventId: string,
	registrationId: string,
	decision: ReviewDecision,
): Promise<ReviewResult> {
	const user = await actingUser();
	if (
		!recordId.safeParse(eventId).success ||
		!recordId.safeParse(registrationId).success
	)
		return { ok: false, message: NOT_ALLOWED };
	if (!decision.accept && decision.reason.trim().length > REVIEW_REASON_MAX)
		return {
			ok: false,
			message: `Keep the reason under ${REVIEW_REASON_MAX} characters.`,
		};
	const slow = await limited("event.write", { user: user.id });
	if (slow) return { ok: false, message: slow.message };

	const done = await decide(user, eventId, registrationId, decision);
	if (!done.ok) return done;
	revalidatePath("/dashboard/[event]/guests", "page");
	if (!decision.accept) {
		const told = await tellRejected(user, eventId, done.row, decision);
		return told.ok
			? { ok: true }
			: {
					ok: true,
					emailNote:
						told.note ??
						`Rejected, but the email to ${done.row.attendee_email} didn't send. Their page shows the decision.`,
				};
	}
	const told = await tellAccepted(user, eventId, done.row);
	if (told.ok) return { ok: true };
	return {
		ok: true,
		emailNote:
			told.note ??
			(done.row.outcome === "offered"
				? `Accepted, but the link to pay didn't reach ${done.row.attendee_email}. Their place is still held.`
				: `Accepted, but their pass didn't send. Send it again from their pass.`),
	};
}

export type BulkReviewResult =
	| {
			ok: true;
			/** Accepted or rejected. */
			done: number;
			/** Not pending (decided already, or not an application). */
			skipped: number;
			/** Not done, and why, by name. */
			failed: { name: string; reason: string }[];
			/** Decided, but their email didn't go. */
			unemailed: number;
	  }
	| { ok: false; message: string };

/**
 * Accepts or rejects the selected applications, one by one through the same
 * steps as one guest's, so each is checked, recorded and emailed alike.
 * Accepting stops being possible once the ticket fills: those after it are
 * listed as not done.
 */
export async function reviewGuests(
	eventId: string,
	registrationIds: string[],
	decision: ReviewDecision,
): Promise<BulkReviewResult> {
	const user = await actingUser();
	const ids = [...new Set(registrationIds)];
	if (
		!recordId.safeParse(eventId).success ||
		ids.length === 0 ||
		ids.length > BULK_REVIEWS ||
		!ids.every((id) => recordId.safeParse(id).success)
	)
		return {
			ok: false,
			message: `Choose 1 to ${BULK_REVIEWS} guests at a time.`,
		};
	if (!decision.accept && decision.reason.trim().length > REVIEW_REASON_MAX)
		return {
			ok: false,
			message: `Keep the reason under ${REVIEW_REASON_MAX} characters.`,
		};
	const slow = await limited("event.write", { user: user.id });
	if (slow) return { ok: false, message: slow.message };

	const guests = await asUser(user, (tx) =>
		tx.registration.findMany({
			where: { id: { in: ids }, eventId },
			orderBy: [{ createdAt: "asc" }, { id: "asc" }],
			select: { id: true, attendeeName: true, status: true },
		}),
	);
	let done = 0;
	let skipped = 0;
	let unemailed = 0;
	const failed: { name: string; reason: string }[] = [];
	for (const guest of guests) {
		// Rejected ones can be accepted after all; only pending ones rejected.
		const open = decision.accept
			? guest.status === "pending" || guest.status === "rejected"
			: guest.status === "pending";
		if (!open) {
			skipped++;
			continue;
		}
		const result = await decide(user, eventId, guest.id, decision);
		if (!result.ok) {
			failed.push({
				name: guest.attendeeName,
				reason: result.message.replace(/\.$/, ""),
			});
			continue;
		}
		done++;
		const told = decision.accept
			? await tellAccepted(user, eventId, result.row)
			: await tellRejected(user, eventId, result.row, decision);
		if (!told.ok) unemailed++;
	}
	if (done > 0) revalidatePath("/dashboard/[event]/guests", "page");
	return { ok: true, done, skipped, failed, unemailed };
}

/**
 * Holds an accepted guest's place again after they didn't pay in time
 * (app.offer_place, for the ticket's offer hours), and emails the link to
 * pay again, worded as their acceptance.
 */
export async function offerAgain(
	eventId: string,
	registrationId: string,
): Promise<ReviewResult> {
	const user = await actingUser();
	if (
		!recordId.safeParse(eventId).success ||
		!recordId.safeParse(registrationId).success
	)
		return { ok: false, message: NOT_ALLOWED };
	const slow = await limited("event.write", { user: user.id });
	if (slow) return { ok: false, message: slow.message };
	let row: Reviewed;
	try {
		const found = await asUser(user, async (tx) => {
			await tx.$queryRaw`SELECT app.offer_place(${registrationId}::uuid)`;
			return tx.registration.findFirst({
				where: { id: registrationId, eventId, approvedAt: { not: null } },
				select: {
					id: true,
					ticketCode: true,
					attendeeName: true,
					attendeeEmail: true,
					offerExpiresAt: true,
					ticketType: { select: { name: true, priceMinor: true } },
				},
			});
		});
		if (!found) return { ok: false, message: NOT_ALLOWED };
		row = {
			outcome: "offered",
			registration_id: found.id,
			event_id: eventId,
			ticket_code: found.ticketCode,
			attendee_name: found.attendeeName,
			attendee_email: found.attendeeEmail,
			ticket_name: found.ticketType.name,
			price_minor: found.ticketType.priceMinor,
			offer_expires_at: found.offerExpiresAt,
		};
	} catch (error) {
		const text = error instanceof Error ? error.message : "";
		if (/waitlist: no room/.test(text))
			return {
				ok: false,
				message:
					"No place is free on this ticket. Raise its limit on Tickets first.",
			};
		if (/waitlist: not waiting/.test(text))
			return { ok: false, message: "They're no longer waiting to pay." };
		const message = refusal(error);
		if (message) return { ok: false, message };
		throw error;
	}
	revalidatePath("/dashboard/[event]/guests", "page");
	const told = await tellAccepted(user, eventId, row);
	return told.ok
		? { ok: true }
		: {
				ok: true,
				emailNote:
					told.note ??
					`Held again, but the link to pay didn't reach ${row.attendee_email}.`,
			};
}
