"use server";

import {
	type FormField,
	readForm,
	readSubmission,
	recordId,
	utcToZoned,
} from "@makemyevent/core";
import type { Person, Tx } from "@makemyevent/db";
import { z } from "zod";
import { CashfreeError, cashfreeConfig, createOrder } from "@/lib/cashfree";
import { asUser, asVisitor } from "@/lib/db";
import { emailConfigured } from "@/lib/email";
import { env } from "@/lib/env";
import { signOrder } from "@/lib/order-token";
import { scheduleSync } from "@/lib/payment-sync";
import { emailPass } from "@/lib/pass-mail";
import { masterKey, signView } from "@/lib/pass-token";
import { forget } from "@/lib/shared-cache";
import { limited } from "@/lib/rate-limit";
import { getCurrentUser } from "@/lib/supabase/identity";
import { verifyTurnstile } from "@/lib/turnstile-verify";

/**
 * Registering on an event's public page, for a free ticket.
 *
 * Public, like any form anyone can open. In order:
 *   1. the request's shape is checked (zod) and its size capped;
 *   2. the bot check is confirmed with Cloudflare, on this server;
 *   3. the answers are checked against the event's form as it is now, by
 *      the same rules the team's Invite guest uses (readSubmission);
 *   4. the network and the inbox are rate limited;
 *   5. app.register_self() takes the place, under the event's lock, after
 *      checking everything that decides whether one may be taken at all;
 *   6. the pass is emailed.
 *
 * Nothing the browser sends is trusted beyond being a choice: the event and
 * ticket are ids the database looks up, the price is never sent, and the
 * person is whoever the session says, never a field.
 *
 * A new place gets its ticket on screen at once (View ticket). An email
 * that is already registered is told so, and its pass is emailed to it
 * again (at most once a minute); its ticket is never shown here, since
 * anyone could type an address they know.
 */

export type RegisterState = {
	/**
	 * exists: the email already had a place; its pass was emailed again.
	 * paying: a paid ticket's place is held; the page opens Cashfree's
	 * checkout with `pay`.
	 */
	status: "idle" | "registered" | "waitlisted" | "exists" | "paying";
	/** For paying: Cashfree's session, and its mode. Nothing else. */
	pay?: { session: string; mode: "sandbox" | "production" };
	/** Where the pass went. */
	email?: string;
	/**
	 * Their ticket: the signed ticket page for a place just taken, or the
	 * dashboard's for an email the signed-in account owns. Never for an
	 * email that was already registered by someone the page can't verify.
	 */
	ticketHref?: string;
	/** Registered, but the pass couldn't be emailed just now. */
	mailFailed?: boolean;
	/** Said above the button. */
	error?: string;
	/** Beside the question it's about, by field id. */
	problems?: Record<string, string>;
	/** The ticket filled up: whether its waiting list can be joined instead. */
	full?: { waitlist: boolean };
	/** Changes on every answer, so the bot check fetches a new token. */
	at?: number;
};

/** Far more than a form of 60 questions takes; a runaway body stops here. */
const PAYLOAD_MAX = 64 * 1024;

const payloadShape = z.object({
	ticketId: recordId,
	answers: z.record(z.string(), z.unknown()),
	other: z.record(z.string(), z.string()).default({}),
	waitlist: z.boolean().default(false),
});

const TRY_AGAIN =
	"Something in the form didn't come through. Reload the page and try again.";
const NOT_CHECKED =
	"We couldn't check that you're not a bot. Try again in a moment.";
const UNAVAILABLE =
	"Registration can't take you just now. Try again in a few minutes.";

/** What the database said, in words for the guest; null for anything else. */
function refusal(text: string): string | null {
	const known: [RegExp, string][] = [
		[
			/registration: unavailable/,
			"This ticket isn't available. Reload the page to see what's open.",
		],
		[/registration: cancelled/, "This event was cancelled."],
		[/registration: not open/, "Registration hasn't opened yet."],
		[/registration: closed/, "Registration has closed."],
		[/registration: paused/, "The host has paused registration for now."],
		[/registration: ticket closed/, "This ticket is closed."],
		[/registration: invite only/, "This ticket is by invitation only."],
		[/registration: paid/, "Payments for this ticket open soon."],
		[/registration: not paid/, TRY_AGAIN],
		[/registration: no phone/, "Give a mobile number: the payment needs one."],
		[/registration: currency/, "Payments for this ticket open soon."],
		[
			/registration: in progress/,
			"A payment for this email is already in progress. Finish it, or try again in 20 minutes.",
		],
		[/registration: no waitlist/, "This ticket has no waiting list."],
		[/registration: bad input/, TRY_AGAIN],
		// Not "blocked": that would tell anyone typing an address whether it is.
		[
			/blocked contact/,
			"We couldn't register you for this event. Contact the host if you think this is a mistake.",
		],
	];
	for (const [pattern, words] of known) if (pattern.test(text)) return words;
	return null;
}

type Registered = {
	registration_id: string;
	ticket_code: string;
	outcome: "registered" | "waitlisted" | "exists";
	send_pass: boolean;
};

export async function register(
	eventId: string,
	_previous: RegisterState,
	form: FormData,
): Promise<RegisterState> {
	const at = Date.now();
	const raw = form.get("payload");
	if (
		!recordId.safeParse(eventId).success ||
		typeof raw !== "string" ||
		raw.length > PAYLOAD_MAX
	)
		return { status: "idle", error: TRY_AGAIN, at };
	let parsed: z.infer<typeof payloadShape>;
	try {
		const shape = payloadShape.safeParse(JSON.parse(raw));
		if (!shape.success) return { status: "idle", error: TRY_AGAIN, at };
		parsed = shape.data;
	} catch {
		return { status: "idle", error: TRY_AGAIN, at };
	}

	const verdict = await verifyTurnstile(form.get("captcha"), "register");
	if (verdict === "failed") return { status: "idle", error: NOT_CHECKED, at };
	if (verdict === "unavailable")
		return { status: "idle", error: UNAVAILABLE, at };

	// The form as it is now, read as a visitor: a draft is not found.
	const event = await asVisitor(async (tx) => {
		const row = await tx.event.findUnique({
			where: { id: eventId },
			select: {
				id: true,
				title: true,
				startsAt: true,
				timeZone: true,
				format: true,
				venueName: true,
				venueAddress: true,
				ticketKeyVersion: true,
			},
		});
		if (!row) return null;
		// One at a time, on the transaction's one connection.
		const ticketTypes = await tx.ticketType.findMany({
			where: { id: parsed.ticketId, eventId },
			select: { name: true, waitlistEnabled: true, priceMinor: true },
		});
		const formFields = await tx.formField.findMany({
			where: { eventId, archivedAt: null },
			orderBy: { position: "asc" },
			select: {
				id: true,
				kind: true,
				core: true,
				label: true,
				placeholder: true,
				help: true,
				required: true,
				settings: true,
				showIf: true,
			},
		});
		return { ...row, ticketTypes, formFields };
	});
	const ticket = event?.ticketTypes[0];
	if (!event || !ticket)
		return {
			status: "idle",
			error: refusal("registration: unavailable") ?? TRY_AGAIN,
			at,
		};
	const read = readForm(event.formFields);
	const fields: FormField[] = read.ok ? read.fields : [];
	if (fields.some((f) => f.kind === "file"))
		return { status: "idle", error: UNAVAILABLE, at };

	const today = utcToZoned(new Date(), event.timeZone ?? "UTC").date;
	const submission = readSubmission(
		fields,
		{ answers: parsed.answers, other: parsed.other },
		parsed.ticketId,
		today,
	);
	if (!submission.ok)
		return {
			status: "idle",
			error: submission.message,
			problems: submission.problems,
			at,
		};

	const paid = ticket.priceMinor > 0n;
	const slow = await limited(paid ? "event.checkout" : "event.register", {
		email: submission.email,
	});
	if (slow) return { status: "idle", error: slow.message, at };

	// Signed in: the place becomes theirs if the account's email is this one
	// (the database compares; nothing sent decides it).
	const user = await getCurrentUser();
	const person: Person | null = user ? { id: user.id, aal: user.aal } : null;
	const answers = submission.rows.map((row) => ({
		field_id: row.fieldId,
		value: row.value,
		other_text: row.otherText,
	}));

	if (paid) {
		if (parsed.waitlist)
			return {
				status: "idle",
				error: "This ticket has no waiting list.",
				at,
			};
		return startCheckout({
			event,
			ticketId: parsed.ticketId,
			ticketName: ticket.name,
			name: submission.name,
			email: submission.email,
			answers,
			person,
			owner: user?.email?.toLowerCase() === submission.email,
			at,
		});
	}

	let result: Registered;
	try {
		const take = (tx: Tx) =>
			tx.$queryRaw<Registered[]>`
				SELECT * FROM app.register_self(
					${eventId}::uuid, ${parsed.ticketId}::uuid,
					${submission.name}, ${submission.email},
					${JSON.stringify(answers)}::jsonb, ${parsed.waitlist}
				)`;
		const rows = await (person ? asUser(person, take) : asVisitor(take));
		const row = rows[0];
		if (!row) return { status: "idle", error: TRY_AGAIN, at };
		result = row;
	} catch (error) {
		const text = error instanceof Error ? error.message : "";
		if (/event full|ticket full/.test(text))
			return {
				status: "idle",
				error: ticket.waitlistEnabled
					? "This ticket just filled up. You can join its waiting list instead."
					: "This ticket just filled up.",
				full: { waitlist: ticket.waitlistEnabled },
				at,
			};
		const words = refusal(text);
		if (words) return { status: "idle", error: words, at };
		throw error;
	}

	await forget(`places:${eventId}`);
	const master = masterKey();
	const owner = user?.email?.toLowerCase() === submission.email;
	// The ticket is shown only to whoever just made it, or to the account
	// that owns the email. Typing an email that is already registered gets
	// its pass emailed to that inbox, never shown here: the QR is the way in.
	const ticketHref =
		result.outcome === "registered" && master
			? `/t/${signView(master, {
					eventId,
					registrationId: result.registration_id,
					version: event.ticketKeyVersion,
				})}`
			: owner && result.outcome === "exists"
				? `/dashboard/attending/${result.registration_id}`
				: undefined;
	const status = result.outcome;
	const done = {
		email: submission.email,
		...(ticketHref ? { ticketHref } : {}),
		at,
	};
	if (status === "waitlisted") return { status, ...done };
	if (!result.send_pass) return { status, ...done };

	const inbox = await limited("passes.recipient", { email: submission.email });
	if (!master || !emailConfigured() || inbox)
		return { status, mailFailed: true, ...done };
	const sent = await emailPass(
		master,
		event,
		{
			id: result.registration_id,
			attendeeName: submission.name,
			attendeeEmail: submission.email,
			ticketCode: result.ticket_code,
			ticketName: ticket.name,
		},
		at,
	);
	if (!sent.ok) {
		console.error(
			JSON.stringify({
				event: "register.pass_email_failed",
				registration: result.registration_id,
				detail: sent.message,
			}),
		);
		return { status, mailFailed: true, ...done };
	}
	return { status, ...done };
}

type CheckoutRow = {
	order_id: string | null;
	outcome: "created" | "resumed" | "exists";
	total_minor: bigint | null;
	currency: string | null;
	purchaser_phone: string | null;
	expires_at: Date | null;
	payment_session_id: string | null;
	registration_id: string | null;
	ticket_code: string | null;
	send_pass: boolean;
};

const PAYMENT_DOWN =
	"Payment can't be started just now. Try again in a few minutes.";

/** Cashfree's own expiry: four minutes inside the hold, so a payment it
 * accepts always lands while the place is still held. */
const GATEWAY_MARGIN_MS = 4 * 60 * 1000;

/**
 * A paid ticket: holds the place (app.begin_checkout, which works out what
 * is owed from the ticket itself), makes the order with Cashfree, and hands
 * the page Cashfree's session to open. Nothing here confirms a payment:
 * only Cashfree's own record does, read by lib/settle-order.ts.
 */
async function startCheckout(input: {
	event: {
		id: string;
		title: string;
		startsAt: Date | null;
		timeZone: string | null;
		format: string;
		venueName: string | null;
		venueAddress: string | null;
		ticketKeyVersion: number;
	};
	ticketId: string;
	ticketName: string;
	name: string;
	email: string;
	answers: { field_id: string; value: unknown; other_text: string | null }[];
	person: Person | null;
	owner: boolean;
	at: number;
}): Promise<RegisterState> {
	const { event, at } = input;
	let mode: "sandbox" | "production";
	try {
		const config = cashfreeConfig();
		if (!config)
			return {
				status: "idle",
				error: "Payments for this ticket open soon.",
				at,
			};
		mode = config.mode;
	} catch (error) {
		console.error(
			JSON.stringify({
				event: "checkout.misconfigured",
				detail: error instanceof Error ? error.message : "",
			}),
		);
		return { status: "idle", error: PAYMENT_DOWN, at };
	}
	const master = masterKey();
	if (!master) {
		console.error(JSON.stringify({ event: "checkout.no_signing_key" }));
		return { status: "idle", error: PAYMENT_DOWN, at };
	}

	let row: CheckoutRow;
	try {
		const begin = (tx: Tx) =>
			tx.$queryRaw<CheckoutRow[]>`
				SELECT * FROM app.begin_checkout(
					${event.id}::uuid, ${input.ticketId}::uuid,
					${input.name}, ${input.email},
					${JSON.stringify(input.answers)}::jsonb
				)`;
		const rows = await (input.person
			? asUser(input.person, begin)
			: asVisitor(begin));
		const first = rows[0];
		if (!first) return { status: "idle", error: TRY_AGAIN, at };
		row = first;
	} catch (error) {
		const text = error instanceof Error ? error.message : "";
		if (/event full|ticket full/.test(text))
			return {
				status: "idle",
				error:
					"Every place is taken or being paid for right now. If someone doesn't finish paying, a place opens again within 20 minutes.",
				at,
			};
		const words = refusal(text);
		if (words) return { status: "idle", error: words, at };
		throw error;
	}

	if (row.outcome === "exists") {
		// The same as a free ticket's: the pass goes to the inbox, never here.
		const done = {
			status: "exists" as const,
			email: input.email,
			...(input.owner && row.registration_id
				? { ticketHref: `/dashboard/attending/${row.registration_id}` }
				: {}),
			at,
		};
		if (!row.send_pass || !row.registration_id || !row.ticket_code) return done;
		const inbox = await limited("passes.recipient", { email: input.email });
		if (!emailConfigured() || inbox) return { ...done, mailFailed: true };
		const sent = await emailPass(master, event, {
			id: row.registration_id,
			attendeeName: input.name,
			attendeeEmail: input.email,
			ticketCode: row.ticket_code,
			ticketName: input.ticketName,
		});
		return sent.ok ? done : { ...done, mailFailed: true };
	}

	const orderId = row.order_id;
	if (!orderId || row.total_minor === null || !row.currency || !row.expires_at)
		return { status: "idle", error: TRY_AGAIN, at };
	if (row.payment_session_id)
		return {
			status: "paying",
			pay: { session: row.payment_session_id, mode },
			at,
		};

	let session: string;
	try {
		session = await createOrder({
			orderId,
			totalMinor: row.total_minor,
			currency: row.currency,
			name: input.name,
			email: input.email,
			phone: row.purchaser_phone ?? "",
			returnUrl: `${env.appUrl}/orders/${signOrder(master, orderId)}`,
			expiresAt: new Date(row.expires_at.getTime() - GATEWAY_MARGIN_MS),
			note: `${event.title} · ${input.ticketName}`,
		});
	} catch (error) {
		console.error(
			JSON.stringify({
				event: "checkout.order_failed",
				order: orderId,
				code: error instanceof CashfreeError ? error.code : null,
				status: error instanceof CashfreeError ? error.status : null,
			}),
		);
		// The place goes back at once, rather than in 20 minutes.
		await asVisitor(
			(tx) => tx.$executeRaw`SELECT app.release_hold(${orderId}::uuid)`,
		).catch(() => undefined);
		return { status: "idle", error: PAYMENT_DOWN, at };
	}
	await asVisitor(
		(tx) =>
			tx.$executeRaw`SELECT app.attach_payment_session(${orderId}::uuid, ${session})`,
	);
	// The safety net, for a guest who never comes back and a webhook that
	// never arrives: checks of Cashfree's record over the next hour and a
	// half. Never holds up the guest: it can't throw.
	await scheduleSync(orderId, 1);
	return { status: "paying", pay: { session, mode }, at };
}
