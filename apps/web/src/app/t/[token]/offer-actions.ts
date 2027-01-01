"use server";

import { after } from "next/server";
import { CashfreeError, cashfreeConfig, createOrder } from "@/lib/cashfree";
import { asVisitor } from "@/lib/db";
import { emailConfigured } from "@/lib/email";
import { env } from "@/lib/env";
import { signOrder } from "@/lib/order-token";
import { emailPasses, PASS_MAIL_EVENT } from "@/lib/pass-mail";
import { masterKey, readView } from "@/lib/pass-token";
import { scheduleSync } from "@/lib/payment-sync";
import { limited } from "@/lib/rate-limit";
import { scheduleDue } from "@/lib/waitlist";

/**
 * Taking a place offered from the waiting list, from the guest's ticket
 * page. The signed link in the offer email says whose place it is; the
 * database says whether the offer is still live (app.claim_offer,
 * app.begin_offer_checkout). A paid place is confirmed only by the settle
 * step, from Cashfree's own record, as any order is.
 */

export type OfferResult =
	| { ok: true; claimed: true }
	| { ok: true; pay: { session: string; mode: "sandbox" | "production" } }
	| { ok: false; message: string };

const GONE =
	"This offer has ended, and the place went to the next person waiting. You’re still on the waiting list.";
const TRY_AGAIN = "Something went wrong. Try again.";
const PAYMENT_DOWN =
	"Payment can’t be started just now. Try again in a few minutes.";
/** Cashfree's own expiry, four minutes inside the hold (as checkout's). */
const GATEWAY_MARGIN_MS = 4 * 60 * 1000;

function refused(text: string): string | null {
	if (/waitlist: no offer/.test(text)) return GONE;
	if (/waitlist: event closed|registration: (closed|cancelled)/.test(text))
		return "Registration for this event is closed.";
	if (/registration: in sub-events/.test(text))
		return "This event now takes registrations in its sub-events. Choose one on its page.";
	if (/registration: paused/.test(text))
		return "Registration is paused just now. Your place is still held: try again later.";
	if (
		/registration: (ticket closed|ticket ended|not open|ticket not yet)/.test(
			text,
		)
	)
		return "This ticket isn’t open for registration just now.";
	if (/registration: no phone/.test(text))
		return "Your registration has no mobile number, which the payment needs. Contact the host.";
	if (/registration: currency/.test(text))
		return "Payments for this ticket open soon.";
	if (/event full|ticket full/.test(text))
		return "Every place is taken just now. You’re still on the waiting list.";
	return null;
}

function claimsOf(token: string) {
	const master = masterKey();
	const claims = master ? readView(master, token) : null;
	return master && claims ? { master, claims } : null;
}

/** A free place: confirmed now, and its pass emailed. */
export async function claimOffer(token: string): Promise<OfferResult> {
	const read = claimsOf(token);
	if (!read) return { ok: false, message: GONE };
	const { master, claims } = read;
	const slow = await limited("waitlist.claim", {});
	if (slow) return { ok: false, message: slow.message };

	type Claimed = {
		registration_id: string;
		ticket_code: string;
		attendee_name: string;
		attendee_email: string;
		ticket_name: string;
	};
	let claimed: Claimed | undefined;
	try {
		claimed = (
			await asVisitor(
				(tx) =>
					tx.$queryRaw<Claimed[]>`
					SELECT * FROM app.claim_offer(${claims.registrationId}::uuid, ${claims.eventId}::uuid)`,
			)
		)[0];
	} catch (error) {
		const words = refused(error instanceof Error ? error.message : "");
		if (words) return { ok: false, message: words };
		throw error;
	}
	if (!claimed) return { ok: false, message: TRY_AGAIN };

	const place = claimed;
	// The pass, as at registration; the page shows it now either way.
	after(async () => {
		const inbox = await limited("passes.recipient", {
			email: place.attendee_email,
		});
		if (!emailConfigured() || inbox) return;
		const event = await asVisitor((tx) =>
			tx.event.findFirst({
				where: { id: claims.eventId },
				select: { id: true, ...PASS_MAIL_EVENT },
			}),
		);
		if (!event) return;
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
	});
	return { ok: true, claimed: true };
}

/** A paid place: an order for it, and Cashfree's page to pay on. */
export async function payOffer(token: string): Promise<OfferResult> {
	const read = claimsOf(token);
	if (!read) return { ok: false, message: GONE };
	const { master, claims } = read;
	const slow = await limited("waitlist.claim", {});
	if (slow) return { ok: false, message: slow.message };

	let mode: "sandbox" | "production";
	try {
		const config = cashfreeConfig();
		if (!config)
			return { ok: false, message: "Payments for this ticket open soon." };
		mode = config.mode;
	} catch {
		return { ok: false, message: PAYMENT_DOWN };
	}

	type Row = {
		order_id: string;
		outcome: "created" | "resumed";
		total_minor: bigint;
		currency: string;
		purchaser_phone: string;
		expires_at: Date;
		payment_session_id: string | null;
		attendee_name: string;
		attendee_email: string;
		ticket_name: string;
	};
	let row: Row | undefined;
	try {
		row = (
			await asVisitor(
				(tx) =>
					tx.$queryRaw<Row[]>`
					SELECT * FROM app.begin_offer_checkout(${claims.registrationId}::uuid, ${claims.eventId}::uuid)`,
			)
		)[0];
	} catch (error) {
		const words = refused(error instanceof Error ? error.message : "");
		if (words) return { ok: false, message: words };
		throw error;
	}
	if (!row) return { ok: false, message: TRY_AGAIN };
	if (row.payment_session_id)
		return { ok: true, pay: { session: row.payment_session_id, mode } };

	const orderId = row.order_id;
	let session: string;
	try {
		session = await createOrder({
			orderId,
			totalMinor: row.total_minor,
			currency: row.currency,
			name: row.attendee_name,
			email: row.attendee_email,
			phone: row.purchaser_phone,
			returnUrl: `${env.appUrl}/orders/${signOrder(master, orderId)}`,
			expiresAt: new Date(row.expires_at.getTime() - GATEWAY_MARGIN_MS),
			note: `Waiting list · ${row.ticket_name}`,
		});
	} catch (error) {
		console.error(
			JSON.stringify({
				event: "offer_checkout.order_failed",
				order: orderId,
				code: error instanceof CashfreeError ? error.code : null,
			}),
		);
		await asVisitor(
			(tx) => tx.$executeRaw`SELECT app.release_hold(${orderId}::uuid)`,
		).catch(() => undefined);
		return { ok: false, message: PAYMENT_DOWN };
	}
	await asVisitor(
		(tx) =>
			tx.$executeRaw`SELECT app.attach_payment_session(${orderId}::uuid, ${session})`,
	);
	await scheduleSync(orderId, 1);
	// Not paid in time, and the offer's own time gone: the place moves on.
	const holdEnds = row.expires_at;
	after(() => scheduleDue(claims.eventId, holdEnds));
	return { ok: true, pay: { session, mode } };
}
