"use server";

import {
	type FormField,
	readForm,
	nameProblem,
	readSubmission,
	recordId,
	utcToZoned,
} from "@makemyevent/core";
import type { Person, Tx } from "@makemyevent/db";
import { after } from "next/server";
import { z } from "zod";
import { CashfreeError, cashfreeConfig, createOrder } from "@/lib/cashfree";
import { sendApplicationEmail } from "@/lib/application-mail";
import { applicationView } from "@/lib/application-view";
import { asUser, asVisitor } from "@/lib/db";
import { emailConfigured } from "@/lib/email";
import { env } from "@/lib/env";
import { signOrder } from "@/lib/order-token";
import { scheduleSync } from "@/lib/payment-sync";
import {
	emailPasses,
	PASS_MAIL_EVENT,
	type PassMailEvent,
} from "@/lib/pass-mail";
import { masterKey, signView } from "@/lib/pass-token";
import { forget } from "@/lib/shared-cache";
import { holdNetwork } from "@/lib/hold-network";
import { limited, requestNetwork } from "@/lib/rate-limit";
import { getCurrentUser } from "@/lib/supabase/identity";
import { verifyTurnstile } from "@/lib/turnstile-verify";
import { scheduleDue } from "@/lib/waitlist";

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
	 * applied: an application for a ticket that needs the host's approval.
	 * paying: a paid ticket's place is held; the page opens Cashfree's
	 * checkout with `pay`.
	 */
	status:
		| "idle"
		| "registered"
		| "waitlisted"
		| "exists"
		| "applied"
		| "paying";
	/** exists: no pass was emailed (still waiting, applying, or just sent). */
	noPass?: boolean;
	/** applied: a paid ticket, paid for once accepted. */
	payLater?: boolean;
	/** For paying: Cashfree's session, and its mode. Nothing else. */
	pay?: { session: string; mode: "sandbox" | "production" };
	/** Where the pass went. */
	email?: string;
	/** Group booking: how many places the booking has (more than one). */
	places?: number;
	/** A team booking: the team's name. Each member's pass went to them. */
	team?: string;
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
	// Group booking; the database holds it to the ticket's own limit.
	quantity: z.number().int().min(1).max(50).default(1),
	// A team: its name and members (the leader is the one registering). The
	// database checks each, and the size against the ticket's.
	team: z
		.object({
			name: z.string().max(200),
			members: z
				.array(
					z.object({ name: z.string().max(200), email: z.string().max(320) }),
				)
				.max(49),
		})
		.nullable()
		.default(null),
	// A share link's token or an access code, for an invite-only ticket.
	// The database decides whether it opens this ticket.
	invite: z.string().trim().max(200).nullable().default(null),
	// A discount code for a paid ticket. The database decides what it takes
	// off, and whether it can be used.
	coupon: z.string().trim().max(60).nullable().default(null),
});

const TRY_AGAIN =
	"Something in the form didn’t come through. Reload the page and try again.";
const NOT_CHECKED =
	"We couldn’t check that you’re not a bot. Try again in a moment.";
const UNAVAILABLE =
	"Registration can’t take you just now. Try again in a few minutes.";

/** What the database said, in words for the guest; null for anything else. */
function refusal(text: string): string | null {
	const known: [RegExp, string][] = [
		[
			/registration: unavailable/,
			"This ticket isn’t available. Reload the page to see what’s open.",
		],
		[/registration: cancelled/, "This event was cancelled."],
		[
			/checkout: network holds/,
			"Many people on your network are paying for this event right now. Try again in a few minutes.",
		],
		[/registration: not open/, "Registration hasn’t opened yet."],
		[/registration: closed/, "Registration has closed."],
		[/registration: paused/, "The host has paused registration for now."],
		[
			/registration: in sub-events/,
			"Guests register in each of this event’s events. Choose one on this page.",
		],
		[
			/upload: not ready/,
			"A file didn’t finish uploading. Remove it, add it again, then register.",
		],
		[/registration: ticket closed/, "This ticket is closed."],
		[/registration: ticket not yet/, "This ticket isn’t available yet."],
		[/registration: ticket ended/, "This ticket is no longer available."],
		[/registration: invite only/, "This ticket is by invitation only."],
		[
			/registration: ticket not released/,
			"This ticket isn’t on sale yet. It opens once an earlier ticket sells out or closes.",
		],
		[
			/registration: ticket not for answer/,
			"This ticket isn’t open for your answers. Check your answers, or choose another ticket.",
		],
		[
			/registration: invite invalid/,
			"That invitation isn’t valid any more. Ask the host for a new one.",
		],
		[
			/registration: invite email/,
			"This invitation is for a different email. Use the email it was sent to.",
		],
		[
			/registration: invite used/,
			"That invitation has been used as many times as it allows.",
		],
		[/registration: paid/, "Payments for this ticket open soon."],
		[/registration: not paid/, TRY_AGAIN],
		[/registration: no phone/, "Give a mobile number: the payment needs one."],
		[/registration: currency/, "Payments for this ticket open soon."],
		[
			/registration: in progress/,
			"A payment for this email is already in progress. Finish it, or try again in 20 minutes.",
		],
		[/registration: no waitlist/, "This ticket has no waiting list."],
		[
			/registration: too many/,
			"That’s more than one booking can take for this ticket. Choose fewer.",
		],
		[/registration: bad input/, TRY_AGAIN],
		[/registration: team needed/, "Add your team’s name and members."],
		[/registration: team name/, "Give your team a name."],
		[
			/registration: member details/,
			"Give each member’s name and a valid email.",
		],
		[
			/registration: member twice/,
			"Each member needs their own email, different from yours.",
		],
		[
			/registration: team size/,
			"Your team is smaller than this ticket allows. Add members.",
		],
		[
			/coupon: invalid/,
			"That discount code isn’t valid. Check it, or remove it to pay the full price.",
		],
		[/coupon: not yet/, "That discount code can’t be used yet."],
		[
			/coupon: ended/,
			"That discount code has ended. Remove it to pay the full price.",
		],
		[/coupon: other ticket/, "That discount code isn’t for this ticket."],
		[
			/coupon: used up/,
			"That discount code has been used up. Remove it to pay the full price.",
		],
		// Not "blocked": that would tell anyone typing an address whether it is.
		[
			/blocked contact/,
			"We couldn’t register you for this event. Contact the host if you think this is a mistake.",
		],
	];
	for (const [pattern, words] of known) if (pattern.test(text)) return words;
	const codeLeft = /coupon: only (\d+) left/.exec(text);
	if (codeLeft)
		return codeLeft[1] === "1"
			? "That discount code has 1 place left. Choose 1 ticket."
			: `That discount code has ${codeLeft[1]} places left. Choose ${codeLeft[1]} tickets or fewer.`;
	const member = /registration: member registered (\S+)/.exec(text);
	if (member)
		return `${member[1]} is already registered for this event. Each person can be on one team.`;
	const left = /registration: only (\d+) left/.exec(text);
	if (left)
		return left[1] === "1"
			? "Only 1 place is left. Choose 1 ticket."
			: `Only ${left[1]} places are left. Choose ${left[1]} tickets or fewer.`;
	return null;
}

/**
 * Someone applied again with an email whose application is still waiting
 * or was rejected: that inbox gets the link to where it stands, at most
 * once an hour for the same application.
 */
async function remindApplicant(
	event: {
		title: string;
		startsAt: Date | null;
		timeZone: string | null;
		ticketKeyVersion: number;
	},
	eventId: string,
	registrationId: string,
): Promise<void> {
	const view = await applicationView(registrationId, eventId).catch(() => null);
	if (!view || (view.status !== "pending" && view.status !== "rejected"))
		return;
	const hour = Math.floor(Date.now() / 3_600_000);
	await sendApplicationEmail({
		event: { ...event, id: eventId },
		registrationId,
		to: view.email,
		ticketName: view.ticketName,
		kind: view.status === "pending" ? "reminder" : "rejected",
		payLater: view.priceMinor > 0,
		reason: view.reason,
		resubmit: view.resubmit && view.eventOpen,
		idempotencyKey: `application-reminder:${registrationId}:${hour}`,
	});
}

type Registered = {
	registration_id: string;
	ticket_code: string;
	outcome: "registered" | "waitlisted" | "exists" | "pending";
	send_pass: boolean;
	attendee_name: string;
	attendee_email: string;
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
			select: { id: true, ...PASS_MAIL_EVENT },
		});
		if (!row) return null;
		// One at a time, on the transaction's one connection.
		const ticketTypes = await tx.ticketType.findMany({
			where: { id: parsed.ticketId, eventId },
			select: {
				name: true,
				waitlistEnabled: true,
				priceMinor: true,
				booking: true,
				needsApproval: true,
			},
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

	// A team is its leader and members: that many places, one booking.
	const team = ticket.booking === "team" ? parsed.team : null;
	if (ticket.booking === "team" && (!team || parsed.waitlist))
		return {
			status: "idle",
			error: refusal("registration: team needed") ?? TRY_AGAIN,
			at,
		};
	// Each member's name by the same rules as the leader's (person-name.ts);
	// the database still checks the rest.
	const badMember = team?.members.find((m) => nameProblem(m.name) !== null);
	if (badMember)
		return {
			status: "idle",
			error: `${nameProblem(badMember.name)} (${badMember.email || "a team member"})`,
			at,
		};
	const quantity = team ? team.members.length + 1 : parsed.quantity;
	const teamJson = team ? JSON.stringify(team) : null;

	const paid = ticket.priceMinor > 0n;
	const slow = await limited(paid ? "event.checkout" : "event.register", {
		email: submission.email,
	});
	if (slow) return { status: "idle", error: slow.message, at };

	// Signed in: the place becomes theirs if the account's email is this one
	// (the database compares; nothing sent decides it).
	const user = await getCurrentUser();
	const person: Person | null = user
		? { id: user.id, aal: user.aal, hasAuthenticator: user.hasAuthenticator }
		: null;
	const answers = submission.rows.map((row) => ({
		field_id: row.fieldId,
		value: row.value,
		other_text: row.otherText,
	}));

	// A paid ticket's waiting list is joined free, below; the place is paid
	// for when it's offered, from the guest's ticket page. So is an
	// application, paid for once accepted.
	if (paid && !parsed.waitlist && !ticket.needsApproval) {
		return startCheckout({
			event,
			ticketId: parsed.ticketId,
			quantity,
			team: teamJson,
			invite: parsed.invite || null,
			coupon: parsed.coupon || null,
			ticketName: ticket.name,
			waitlist: ticket.waitlistEnabled,
			name: submission.name,
			email: submission.email,
			answers,
			person,
			owner: user?.email?.toLowerCase() === submission.email,
			at,
		});
	}

	let places: Registered[];
	try {
		const take = async (tx: Tx) => {
			// Each file answered is checked and held for this transaction.
			await tx.$executeRaw`SELECT app.require_form_uploads(${eventId}::uuid, ${JSON.stringify(answers)}::jsonb)`;
			return tx.$queryRaw<Registered[]>`
				SELECT * FROM app.register_self(
					${eventId}::uuid, ${parsed.ticketId}::uuid,
					${submission.name}, ${submission.email},
										${JSON.stringify(answers)}::jsonb, ${parsed.waitlist},
					${parsed.waitlist ? 1 : quantity}::int, ${teamJson}::jsonb,
					${parsed.invite || null}
				)`;
		};
		places = await (person ? asUser(person, take) : asVisitor(take));
		if (places.length === 0) return { status: "idle", error: TRY_AGAIN, at };
	} catch (error) {
		const text = error instanceof Error ? error.message : "";
		if (/registration: waitlist first/.test(text)) return waitFirst(at);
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

	const result = places[0] as Registered;
	await forget(`places:${eventId}`);
	const master = masterKey();
	const owner = user?.email?.toLowerCase() === submission.email;
	// The ticket is shown only to whoever just made it, or to the account
	// that owns the email. Typing an email that is already registered gets
	// its pass emailed to that inbox, never shown here: the QR is the way in.
	const ticketHref =
		(result.outcome === "registered" || result.outcome === "pending") && master
			? `/t/${signView(master, {
					eventId,
					registrationId: result.registration_id,
					version: event.ticketKeyVersion,
				})}`
			: owner && result.outcome === "exists"
				? `/dashboard/attending/${result.registration_id}`
				: undefined;
	const status = result.outcome === "pending" ? "applied" : result.outcome;
	const done = {
		email: submission.email,
		...(places.length > 1 ? { places: places.length } : {}),
		...(team && result.outcome === "registered"
			? { team: team.name.trim() }
			: {}),
		...(ticketHref ? { ticketHref } : {}),
		at,
	};
	if (status === "waitlisted") return { status, ...done };
	if (status === "applied") {
		// After the page has its answer: the email is a copy of it, with
		// the link to their page.
		after(() =>
			sendApplicationEmail({
				event: { ...event, id: eventId },
				registrationId: result.registration_id,
				to: submission.email,
				ticketName: ticket.name,
				kind: "received",
				payLater: paid,
				idempotencyKey: `application-received:${result.registration_id}`,
			}),
		);
		return { status, payLater: paid, ...done };
	}
	if (!result.send_pass) {
		if (status !== "exists") return { status, ...done };
		// Already applied with this email: where it stands goes to that
		// inbox, never shown here (anyone can type an email).
		after(() => remindApplicant(event, eventId, result.registration_id));
		return { status, noPass: true, ...done };
	}

	const inbox = await limited("passes.recipient", { email: submission.email });
	if (!master || !emailConfigured() || inbox)
		return { status, mailFailed: true, ...done };
	const sent = await emailPasses(
		master,
		event,
		{
			attendeeName: submission.name,
			attendeeEmail: submission.email,
			ticketName: ticket.name,
		},
		places.map((p) => ({
			id: p.registration_id,
			ticketCode: p.ticket_code,
			attendeeName: p.attendee_name,
			attendeeEmail: p.attendee_email,
		})),
		at,
	);
	if (!sent.ok) {
		console.error(
			JSON.stringify({
				event: "register.pass_email_failed",
				registrations: sent.failed,
			}),
		);
		return { status, mailFailed: true, ...done };
	}
	return { status, ...done };
}

type CheckoutRow = {
	order_id: string | null;
	/** free: a code took the whole price; the places are confirmed. */
	outcome: "created" | "resumed" | "exists" | "free";
	total_minor: bigint | null;
	currency: string | null;
	purchaser_phone: string | null;
	expires_at: Date | null;
	payment_session_id: string | null;
	registration_id: string | null;
	ticket_code: string | null;
	send_pass: boolean;
	attendee_name: string | null;
	attendee_email: string | null;
};

const PAYMENT_DOWN =
	"Payment can’t be started just now. Try again in a few minutes.";

/** Cashfree's own expiry: four minutes inside the hold, so a payment it
 * accepts always lands while the place is still held. */
const GATEWAY_MARGIN_MS = 4 * 60 * 1000;

/**
 * A paid ticket: holds the place (app.begin_checkout, which works out what
 * is owed from the ticket itself), makes the order with Cashfree, and hands
 * the page Cashfree's session to open. Nothing here confirms a payment:
 * only Cashfree's own record does, read by lib/settle-order.ts.
 */
/** People are waiting, or "Waitlist on" is reached: the list, not a place. */
function waitFirst(at: number): RegisterState {
	return {
		status: "idle",
		error:
			"Places for this ticket go to its waiting list first. Join it, and you’ll get an email when a place is offered to you.",
		full: { waitlist: true },
		at,
	};
}

async function startCheckout(input: {
	event: PassMailEvent;
	ticketId: string;
	quantity: number;
	/** A team, as JSON for the database; null for any other booking. */
	team: string | null;
	/** A share link's token or an access code; null for none. */
	invite: string | null;
	/** A discount code; null for none. */
	coupon: string | null;
	ticketName: string;
	/** Whether it has a waiting list to send them to. */
	waitlist: boolean;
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

	// The database caps the unpaid places one network holds (orders.hold_network).
	const network = holdNetwork(master, await requestNetwork());
	let rows: CheckoutRow[];
	try {
		const begin = async (tx: Tx) => {
			if (network)
				await tx.$executeRaw`SELECT set_config('app.hold_network', ${network}, true)`;
			// Files are checked now; the paid answers attach them when the
			// payment is recorded.
			await tx.$executeRaw`SELECT app.require_form_uploads(${event.id}::uuid, ${JSON.stringify(input.answers)}::jsonb)`;
			return tx.$queryRaw<CheckoutRow[]>`
				SELECT * FROM app.begin_checkout(
					${event.id}::uuid, ${input.ticketId}::uuid,
					${input.name}, ${input.email},
										${JSON.stringify(input.answers)}::jsonb, ${input.quantity}::int,
					${input.team}::jsonb, ${input.invite}, ${input.coupon}
				)`;
		};
		rows = await (input.person
			? asUser(input.person, begin)
			: asVisitor(begin));
		if (rows.length === 0) return { status: "idle", error: TRY_AGAIN, at };
	} catch (error) {
		const text = error instanceof Error ? error.message : "";
		if (/registration: waitlist first/.test(text)) return waitFirst(at);
		if (/event full|ticket full/.test(text))
			return input.waitlist
				? {
						status: "idle",
						error:
							"Every place is taken or being paid for right now. You can join the waiting list instead.",
						full: { waitlist: true },
						at,
					}
				: {
						status: "idle",
						error:
							"Every place is taken or being paid for right now. If someone doesn’t finish paying, a place opens again within 20 minutes.",
						at,
					};
		const words = refusal(text);
		if (words) return { status: "idle", error: words, at };
		throw error;
	}

	const row = rows[0] as CheckoutRow;
	// If it isn't paid, its place goes to the waiting list when the hold ends.
	const holdEnds = row.expires_at;
	if (input.waitlist && holdEnds)
		after(() => scheduleDue(input.event.id, holdEnds));
	if (row.outcome === "free") return confirmedFree(input, rows, master);
	if (row.outcome === "exists") {
		// The same as a free ticket's: the pass goes to the inbox, never here.
		const done = {
			status: "exists" as const,
			email: input.email,
			...(rows.length > 1 ? { places: rows.length } : {}),
			...(input.owner && row.registration_id
				? { ticketHref: `/dashboard/attending/${row.registration_id}` }
				: {}),
			at,
		};
		if (!row.send_pass || !row.registration_id || !row.ticket_code) return done;
		const inbox = await limited("passes.recipient", { email: input.email });
		if (!emailConfigured() || inbox) return { ...done, mailFailed: true };
		const sent = await emailPasses(
			master,
			event,
			{
				attendeeName: input.name,
				attendeeEmail: input.email,
				ticketName: input.ticketName,
			},
			rows.flatMap((r) =>
				r.registration_id && r.ticket_code
					? [
							{
								id: r.registration_id,
								ticketCode: r.ticket_code,
								attendeeName: r.attendee_name,
								attendeeEmail: r.attendee_email,
							},
						]
					: [],
			),
		);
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
			note:
				input.quantity > 1
					? `${event.title} · ${input.quantity} × ${input.ticketName}`
					: `${event.title} · ${input.ticketName}`,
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

/**
 * A code that took the whole price: the database confirmed the places with
 * no payment, as a free ticket's. The ticket is shown to whoever just made
 * it, and the passes go to the inbox.
 */
async function confirmedFree(
	input: Parameters<typeof startCheckout>[0],
	rows: CheckoutRow[],
	master: Buffer,
): Promise<RegisterState> {
	const { event, at } = input;
	await forget(`places:${event.id}`);
	const first = rows[0];
	const done = {
		status: "registered" as const,
		email: input.email,
		...(rows.length > 1 ? { places: rows.length } : {}),
		...(input.team
			? { team: (JSON.parse(input.team) as { name: string }).name.trim() }
			: {}),
		...(first?.registration_id
			? {
					ticketHref: `/t/${signView(master, {
						eventId: event.id,
						registrationId: first.registration_id,
						version: event.ticketKeyVersion,
					})}`,
				}
			: {}),
		at,
	};
	const inbox = await limited("passes.recipient", { email: input.email });
	if (!emailConfigured() || inbox) return { ...done, mailFailed: true };
	const sent = await emailPasses(
		master,
		event,
		{
			attendeeName: input.name,
			attendeeEmail: input.email,
			ticketName: input.ticketName,
		},
		rows.flatMap((r) =>
			r.registration_id && r.ticket_code
				? [
						{
							id: r.registration_id,
							ticketCode: r.ticket_code,
							attendeeName: r.attendee_name,
							attendeeEmail: r.attendee_email,
						},
					]
				: [],
		),
		at,
	);
	if (!sent.ok) {
		console.error(
			JSON.stringify({
				event: "register.pass_email_failed",
				registrations: sent.failed,
			}),
		);
		return { ...done, mailFailed: true };
	}
	return done;
}
