"use server";

import { recordId } from "@makemyevent/core";
import { asUser } from "@/lib/db";
import { EMAIL_NOT_SET_UP, emailConfigured, SENDER_INVALID } from "@/lib/email";
import { whenText } from "@/lib/event-text";
import { limited } from "@/lib/rate-limit";
import { actingUser } from "@/lib/require-user";
import { cancelHtml, cancelSubject, cancelText } from "./cancel-email";
import { sendEventEmail } from "@/lib/event-email";

/** Guests per call, so a big list is many short calls the page can follow. */
const BATCH = 10;

export type NoticeResult =
	| {
			ok: true;
			sent: number;
			/** Guests still to be told, after this call. */
			remaining: number;
			failed: { name: string; reason: string }[];
	  }
	| { ok: false; message: string; retryAfter?: number };

/**
 * Emails up to ten guests of a cancelled event that it is cancelled, and
 * whom to contact: the owner and the admins who have joined. Each guest is
 * marked when told, one by one, so the page can call this again until none
 * are left, and a send that stopped part-way carries on without doubling.
 *
 * Only for a cancelled event, and only by those who manage it.
 */
export async function sendCancelNotices(
	eventId: string,
): Promise<NoticeResult> {
	const user = await actingUser();
	if (!recordId.safeParse(eventId).success)
		return { ok: false, message: "That event was not found." };
	if (!emailConfigured()) return { ok: false, message: EMAIL_NOT_SET_UP };

	const data = await asUser(user, async (tx) => {
		const event = await tx.event.findUnique({
			where: { id: eventId },
			select: {
				title: true,
				status: true,
				startsAt: true,
				timeZone: true,
				host: { select: { email: true } },
				members: {
					where: { role: "admin", userId: { not: null } },
					select: { email: true },
					orderBy: { createdAt: "asc" },
				},
			},
		});
		const [manages] = await tx.$queryRaw<{ ok: boolean }[]>`
			SELECT app.manages_event(${eventId}::uuid) AS ok`;
		if (!event || manages?.ok !== true) return null;
		const due = await tx.registration.findMany({
			where: {
				eventId,
				status: { not: "cancelled" },
				cancelNoticeSentAt: null,
			},
			orderBy: { id: "asc" },
			take: BATCH,
			select: {
				id: true,
				attendeeName: true,
				attendeeEmail: true,
				source: true,
			},
		});
		return { event, due };
	});
	if (!data)
		return { ok: false, message: "You can't email this event's guests." };
	const { event, due } = data;
	if (event.status !== "cancelled")
		return { ok: false, message: "Only a cancelled event sends these." };

	if (due.length > 0) {
		const slow = await limited("passes.send", { user: user.id }, due.length);
		if (slow)
			return { ok: false, message: slow.message, retryAfter: slow.retryAfter };
	}

	const contacts = [
		...new Set([event.host.email, ...event.members.map((m) => m.email)]),
	];
	const when = whenText(event.startsAt, event.timeZone);
	const failed: { name: string; reason: string }[] = [];
	let sent = 0;
	for (const guest of due) {
		const details = {
			guestName: guest.attendeeName,
			eventTitle: event.title,
			when,
			paid: guest.source === "paid",
			contacts,
		};
		const result = await sendEventEmail(eventId, {
			to: guest.attendeeEmail,
			subject: cancelSubject(event.title),
			html: cancelHtml(details),
			text: cancelText(details),
			replyTo: event.host.email,
			idempotencyKey: `cancel-notice-${guest.id}`,
		});
		if (!result.ok) {
			failed.push({ name: guest.attendeeName, reason: result.message });
			if (
				!result.retry &&
				(result.message === EMAIL_NOT_SET_UP ||
					result.message === SENDER_INVALID)
			)
				break;
			continue;
		}
		sent++;
		await asUser(user, (tx) =>
			tx.registration.updateMany({
				where: { id: guest.id, eventId, cancelNoticeSentAt: null },
				data: { cancelNoticeSentAt: new Date() },
			}),
		);
	}

	const remaining = await asUser(user, (tx) =>
		tx.registration.count({
			where: {
				eventId,
				status: { not: "cancelled" },
				cancelNoticeSentAt: null,
			},
		}),
	);
	return { ok: true, sent, remaining, failed };
}
