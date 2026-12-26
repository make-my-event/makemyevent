"use server";

import { after } from "next/server";
import { asVisitor } from "@/lib/db";
import { emailConfigured, sendEmail } from "@/lib/email";
import { whenText } from "@/lib/event-text";
import {
	bySelfHtml,
	bySelfSubject,
	bySelfText,
	type GuestCancelEmail,
	hostNoteHtml,
	hostNoteSubject,
	hostNoteText,
} from "@/lib/guest-cancel-email";
import { masterKey, readView } from "@/lib/pass-token";
import { applicationView } from "@/lib/application-view";
import { limited } from "@/lib/rate-limit";
import { runWaitlist } from "@/lib/waitlist";
import { sendEventEmail } from "@/lib/event-email";

/**
 * A guest cancels their own place, or leaves the waiting list, from their
 * ticket page. The signed link says whose place it is; the database says
 * whether they may (app.cancel_self): free or complimentary, or waiting,
 * before the event starts and before check-in. Then the guest and the host
 * are emailed, and the waiting list moves on.
 */

export type CancelResult = { ok: true } | { ok: false; message: string };

type Cancelled = {
	was_waiting: boolean;
	attendee_name: string;
	attendee_email: string;
	ticket_name: string;
	event_title: string;
	starts_at: Date | null;
	time_zone: string | null;
	host_email: string | null;
};

function refused(text: string): string | null {
	if (/cancel: gone/.test(text)) return "This place is already cancelled.";
	if (/cancel: started/.test(text))
		return "The event has started, so places can't be cancelled here. Contact the organizer.";
	if (/cancel: checked in/.test(text))
		return "You've already been checked in, so this place can't be cancelled.";
	if (/cancel: paid/.test(text))
		return "A paid place is cancelled by the organizer, who handles refunds. Reply to your ticket email to reach them.";
	if (/cancel: team/.test(text))
		return "Your team registered together. Ask your team leader or the organizer to change it.";
	return null;
}

export async function cancelSelf(token: string): Promise<CancelResult> {
	const master = masterKey();
	const claims = master ? readView(master, token) : null;
	if (!claims)
		return {
			ok: false,
			message: "This link isn't valid. Use the one in your email.",
		};
	const slow = await limited("guest.self_cancel", {});
	if (slow) return { ok: false, message: slow.message };

	// An application, withdrawn (waiting or rejected) or (accepted, not yet paid) turned down:
	// told as that, not as a place or the waiting list.
	const before = await applicationView(
		claims.registrationId,
		claims.eventId,
	).catch(() => null);
	const application =
		before?.status === "pending" || before?.status === "rejected"
			? ("pending" as const)
			: before?.status === "waitlisted" && before.approved
				? ("accepted" as const)
				: null;

	let row: Cancelled | undefined;
	try {
		row = (
			await asVisitor(
				(tx) =>
					tx.$queryRaw<Cancelled[]>`
					SELECT * FROM app.cancel_self(${claims.registrationId}::uuid, ${claims.eventId}::uuid)`,
			)
		)[0];
	} catch (error) {
		const words = refused(error instanceof Error ? error.message : "");
		if (words) return { ok: false, message: words };
		throw error;
	}
	if (!row) return { ok: false, message: "Something went wrong. Try again." };

	const done = row;
	after(async () => {
		await runWaitlist(claims.eventId);
		if (!emailConfigured()) return;
		const details: GuestCancelEmail = {
			eventTitle: done.event_title,
			ticketName: done.ticket_name,
			when: whenText(done.starts_at, done.time_zone),
			guestName: done.attendee_name,
			guestEmail: done.attendee_email,
			wasWaiting: done.was_waiting,
			application,
			message: null,
		};
		if (!(await limited("guest.cancel_email", { email: done.attendee_email })))
			await sendEventEmail(claims.eventId, {
				to: done.attendee_email,
				subject: bySelfSubject(details),
				html: bySelfHtml(details),
				text: bySelfText(details),
				...(done.host_email ? { replyTo: done.host_email } : {}),
				idempotencyKey: `self-cancel:${claims.registrationId}`,
			});
		if (done.host_email)
			await sendEmail({
				to: done.host_email,
				subject: hostNoteSubject(details),
				html: hostNoteHtml(details),
				text: hostNoteText(details),
				idempotencyKey: `self-cancel-host:${claims.registrationId}`,
			});
	});
	return { ok: true };
}
