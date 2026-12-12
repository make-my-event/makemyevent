"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { asVisitor } from "@/lib/db";
import { emailConfigured } from "@/lib/email";
import { env } from "@/lib/env";
import { sendEventEmail } from "@/lib/event-email";
import { whenText } from "@/lib/event-text";
import { masterKey, readView } from "@/lib/pass-token";
import { limited } from "@/lib/rate-limit";
import { newTransferToken } from "@/lib/transfer-token";
import {
	offerHtml,
	offerSubject,
	offerText,
	type TransferEmail,
} from "@/lib/transfer-email";

/**
 * A guest passes their place to someone else, from their ticket page
 * (Luma's flow). The signed link says whose place it is; the database says
 * whether it may go (app.start_transfer): a ticket with Transfers on, a
 * confirmed place, before the event starts and check-in, one at a time.
 *
 * The new person is emailed their own link, a random token whose SHA-256
 * alone is stored. The place stays the holder's until they accept it, and
 * the holder may take it back until then (withdrawTransfer).
 */

export type TransferResult = { ok: true } | { ok: false; message: string };

const BAD_LINK = "This link isn't valid. Use the one in your email.";
const TRY_AGAIN = "Something went wrong. Try again.";

const input = z.object({
	name: z
		.string()
		.trim()
		.min(1, "Enter their name.")
		.max(120, "Keep the name under 120 characters."),
	email: z
		.string()
		.trim()
		.toLowerCase()
		.max(320, "That email is too long.")
		.email("Enter their email address, like name@example.com."),
});

function refused(text: string): string | null {
	if (/transfer: gone/.test(text)) return "This place is no longer yours.";
	if (/transfer: off/.test(text))
		return "This ticket can't be transferred. Contact the organizer.";
	if (/transfer: started/.test(text))
		return "The event has started, so tickets can't be transferred now.";
	if (/transfer: checked in/.test(text))
		return "You've already been checked in, so this ticket can't be transferred.";
	if (/transfer: pending/.test(text))
		return "A transfer of this ticket is already waiting. Take it back first.";
	if (/transfer: self/.test(text))
		return "That's your own email. Enter the email of the person you're sending it to.";
	if (/transfer: registered/.test(text))
		return "That person already has a place at this event, or is on its waiting list.";
	if (/transfer: bad input/.test(text)) return "Check their name and email.";
	if (/blocked contact/.test(text))
		return "This ticket can't be sent to that email. Contact the organizer.";
	return null;
}

function claimsOf(token: string) {
	const master = masterKey();
	return master ? readView(master, token) : null;
}

type Started = {
	transfer_id: string;
	from_name: string;
	from_email: string;
	ticket_name: string;
	event_title: string;
	starts_at: Date | null;
	time_zone: string | null;
	host_email: string | null;
};

export async function startTransfer(
	token: string,
	sent: { name: string; email: string },
): Promise<TransferResult> {
	const claims = claimsOf(token);
	if (!claims) return { ok: false, message: BAD_LINK };
	const parsed = input.safeParse(sent);
	if (!parsed.success)
		return {
			ok: false,
			message: parsed.error.issues[0]?.message ?? "Check their name and email.",
		};
	if (!emailConfigured())
		return {
			ok: false,
			message: "Tickets can't be sent just now. Try again later.",
		};
	const slow =
		(await limited("guest.transfer", {})) ??
		(await limited("guest.transfer_email", { email: parsed.data.email }));
	if (slow) return { ok: false, message: slow.message };

	// Theirs alone: only its hash is stored.
	const { token: secret, hash } = newTransferToken();

	let row: Started | undefined;
	try {
		row = (
			await asVisitor(
				(tx) =>
					tx.$queryRaw<Started[]>`
					SELECT * FROM app.start_transfer(
						${claims.registrationId}::uuid, ${claims.eventId}::uuid,
						${parsed.data.name}, ${parsed.data.email}, decode(${hash}, 'hex'))`,
			)
		)[0];
	} catch (error) {
		const words = refused(error instanceof Error ? error.message : "");
		if (words) return { ok: false, message: words };
		throw error;
	}
	if (!row) return { ok: false, message: TRY_AGAIN };

	const details: TransferEmail = {
		eventTitle: row.event_title,
		ticketName: row.ticket_name,
		when: whenText(row.starts_at, row.time_zone),
		fromName: row.from_name,
		toName: parsed.data.name,
		url: `${env.appUrl}/transfer/${secret}`,
	};
	const mailed = await sendEventEmail(claims.eventId, {
		to: parsed.data.email,
		subject: offerSubject(details),
		html: offerHtml(details),
		text: offerText(details),
		// Replies reach the person who sent it, not the organizer.
		replyTo: row.from_email,
		idempotencyKey: `transfer-offer:${row.transfer_id}`,
	});
	if (!mailed.ok) {
		// Nobody can accept a link that never arrived: take it back.
		await asVisitor(
			(tx) =>
				tx.$queryRaw`SELECT app.withdraw_transfer(${claims.registrationId}::uuid, ${claims.eventId}::uuid)`,
		);
		console.error(
			JSON.stringify({
				event: "transfer.offer_email_failed",
				transfer: row.transfer_id,
				message: mailed.message,
			}),
		);
		return {
			ok: false,
			message: "The email to them couldn't be sent. Try again in a minute.",
		};
	}
	// The page again, in this answer: it now shows the transfer waiting.
	revalidatePath("/t/[token]", "page");
	return { ok: true };
}

/** Takes back a transfer that hasn't been accepted. */
export async function withdrawTransfer(token: string): Promise<TransferResult> {
	const claims = claimsOf(token);
	if (!claims) return { ok: false, message: BAD_LINK };
	const slow = await limited("guest.transfer", {});
	if (slow) return { ok: false, message: slow.message };
	const rows = await asVisitor(
		(tx) =>
			tx.$queryRaw<{ taken: boolean }[]>`
			SELECT app.withdraw_transfer(${claims.registrationId}::uuid, ${claims.eventId}::uuid) AS taken`,
	);
	// Either way, the page again, as it now stands.
	revalidatePath("/t/[token]", "page");
	if (!rows[0]?.taken)
		return {
			ok: false,
			message:
				"There's nothing to take back: it was already accepted, or taken back.",
		};
	// Nothing to email: their link now says it was taken back.
	return { ok: true };
}
