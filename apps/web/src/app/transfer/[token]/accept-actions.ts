"use server";

import {
	type FormField,
	readForm,
	readSubmission,
	utcToZoned,
} from "@makemyevent/core";
import { after } from "next/server";
import { z } from "zod";
import { asVisitor } from "@/lib/db";
import { emailConfigured } from "@/lib/email";
import { sendEventEmail } from "@/lib/event-email";
import { whenText } from "@/lib/event-text";
import { emailPasses, PASS_MAIL_EVENT } from "@/lib/pass-mail";
import { masterKey, signView } from "@/lib/pass-token";
import { limited } from "@/lib/rate-limit";
import { forget } from "@/lib/shared-cache";
import { transferHash } from "@/lib/transfer-token";
import { loadTransfer } from "./transfer-data";
import {
	acceptedHtml,
	acceptedSubject,
	acceptedText,
} from "@/lib/transfer-email";

/**
 * The new person accepts a ticket sent to them, from the link in their
 * email. The link's token is the only key: its SHA-256 finds the transfer,
 * and app.accept_transfer() decides, under the event's lock, whether it
 * still may go (not taken back, the holder not checked in, the event not
 * started). Their answers are checked against the event's form as it is
 * now, by the rules registration uses; the email is the one the holder
 * typed, whatever is sent.
 *
 * Accepted: the holder's place is cancelled and a new one made, with a new
 * pass, emailed to the new person; the holder is told.
 */

export type AcceptState = {
	/** Their ticket page, once accepted. */
	ticketHref?: string;
	error?: string;
	problems?: Record<string, string>;
};

/** Far more than a form of 60 questions takes. */
const PAYLOAD_MAX = 64 * 1024;

const shape = z.object({
	answers: z.record(z.string(), z.unknown()),
	other: z.record(z.string(), z.string()).default({}),
});

const TRY_AGAIN = "Something went wrong. Try again.";

function refused(text: string): string | null {
	if (/transfer: gone/.test(text)) return "This link isn’t valid.";
	if (/upload: not ready/.test(text))
		return "A file didn’t finish uploading. Remove it, add it again, then accept.";
	if (/transfer: accepted/.test(text))
		return "This ticket was already accepted. Its pass was emailed to you.";
	if (/transfer: withdrawn/.test(text))
		return "The sender took this ticket back.";
	if (/transfer: lapsed/.test(text))
		return "This ticket can’t be accepted any more: it was used or cancelled, or the event has started.";
	if (/transfer: registered/.test(text))
		return "You already have a place at this event, or are on its waiting list.";
	if (/transfer: bad input/.test(text)) return "Check your name.";
	if (/registration: bad input/.test(text))
		return "The event’s questions changed. Reload the page and try again.";
	if (/blocked contact/.test(text))
		return "This ticket can’t be accepted. Contact the organizer.";
	if (/event full|ticket full/.test(text)) return TRY_AGAIN;
	return null;
}

type Accepted = {
	registration_id: string;
	ticket_code: string;
	attendee_name: string;
	attendee_email: string;
	ticket_name: string;
	from_registration_id: string;
	from_name: string;
	from_email: string;
	event_id: string;
};

export async function acceptTransfer(
	token: string,
	payload: unknown,
): Promise<AcceptState> {
	const hash = transferHash(token);
	if (!hash) return { error: "This link isn’t valid." };
	if (JSON.stringify(payload ?? null).length > PAYLOAD_MAX)
		return { error: TRY_AGAIN };
	const parsed = shape.safeParse(payload);
	if (!parsed.success) return { error: TRY_AGAIN };
	const slow = await limited("transfer.accept", {});
	if (slow) return { error: slow.message };

	const found = await loadTransfer(hash);
	if (!found) return { error: "This link isn’t valid." };
	const { view } = found;
	const read = readForm(found.formFields);
	const fields: FormField[] = read.ok ? read.fields : [];

	// The email is the one the sender typed, whatever came in.
	const emailField = fields.find((f) => f.core === "email");
	const answers = { ...parsed.data.answers };
	if (emailField) answers[emailField.id] = view.to_email;
	const today = utcToZoned(new Date(), view.time_zone ?? "UTC").date;
	const submission = readSubmission(
		fields,
		{ answers, other: parsed.data.other },
		view.ticket_id,
		today,
	);
	if (!submission.ok)
		return { error: submission.message, problems: submission.problems };
	const rows = submission.rows.map((row) => ({
		field_id: row.fieldId,
		value: row.value,
		other_text: row.otherText,
	}));

	let done: Accepted | undefined;
	try {
		done = (
			await asVisitor(async (tx) => {
				// The new guest's own files: a fresh registration takes them.
				await tx.$executeRaw`SELECT app.require_form_uploads(${view.event_id}::uuid, ${JSON.stringify(rows)}::jsonb)`;
				return tx.$queryRaw<Accepted[]>`
					SELECT * FROM app.accept_transfer(decode(${hash}, 'hex'),
						${submission.name}, ${JSON.stringify(rows)}::jsonb)`;
			})
		)[0];
	} catch (error) {
		const words = refused(error instanceof Error ? error.message : "");
		if (words) return { error: words };
		throw error;
	}
	if (!done) return { error: TRY_AGAIN };

	const place = done;
	await forget(`places:${place.event_id}`);
	const master = masterKey();
	after(async () => {
		if (!master || !emailConfigured()) return;
		const event = await asVisitor((tx) =>
			tx.event.findFirst({
				where: { id: place.event_id },
				select: { id: true, ...PASS_MAIL_EVENT },
			}),
		);
		if (!event) return;
		if (!(await limited("passes.recipient", { email: place.attendee_email })))
			await emailPasses(
				master,
				event,
				{
					attendeeName: place.attendee_name,
					attendeeEmail: place.attendee_email,
					ticketName: place.ticket_name,
				},
				[{ id: place.registration_id, ticketCode: place.ticket_code }],
			);
		const details = {
			eventTitle: view.event_title,
			ticketName: place.ticket_name,
			when: whenText(view.starts_at, view.time_zone),
			fromName: place.from_name,
			toName: place.attendee_name,
		};
		if (!(await limited("guest.cancel_email", { email: place.from_email })))
			await sendEventEmail(place.event_id, {
				to: place.from_email,
				subject: acceptedSubject(details),
				html: acceptedHtml(details),
				text: acceptedText(details),
				idempotencyKey: `transfer-accepted:${place.from_registration_id}`,
			});
	});

	return master
		? {
				ticketHref: `/t/${signView(master, {
					eventId: place.event_id,
					registrationId: place.registration_id,
					version: view.key_version,
				})}`,
			}
		: {};
}
