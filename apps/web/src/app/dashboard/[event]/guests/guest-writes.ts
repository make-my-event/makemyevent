"use server";

import {
	type Answer,
	type FormField,
	minorToDecimal,
	normalizeTicketCode,
	type OfflinePaymentInput,
	readForm,
	readOfflinePayment,
	readSubmission,
	recordId,
	utcToZoned,
} from "@makemyevent/core";
import { Prisma, type Tx } from "@makemyevent/db";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { asUser } from "@/lib/db";
import { limited } from "@/lib/rate-limit";
import { actingUser, bringingPeopleIn } from "@/lib/require-user";
import { EMAIL_NOT_SET_UP, emailConfigured } from "@/lib/email";
import { whenText } from "@/lib/event-text";
import {
	byTeamHtml,
	byTeamSubject,
	byTeamText,
	type GuestCancelEmail,
} from "@/lib/guest-cancel-email";
import { runWaitlist } from "@/lib/waitlist";
import {
	allowPastLimits,
	fullNow,
	notAllowedPastLimits,
	pastLimit,
} from "./place-limits";
import { sendEventEmail } from "@/lib/event-email";

/**
 * The team's changes to guests: adding one (Invite guest), correcting their
 * answers (Edit submission), cancelling and restoring. Each runs as the
 * person signed in; row-level security lets the owner, admins and
 * organizers write, and refuses a volunteer whatever is sent.
 *
 * Every submission is checked by readSubmission, the same rules the guest
 * form uses, against the form as it is now; hidden questions are dropped,
 * never stored.
 */

export type GuestFormValues = {
	ticketTypeId: string;
	answers: Record<string, Answer>;
	other: Record<string, string>;
	/**
	 * On a paid ticket: complimentary, or what they paid the organizer
	 * directly. Ignored on a free ticket.
	 */
	payment?: OfflinePaymentInput | null;
};

/** The most a cancel message can say. */
const CANCEL_MESSAGE_MAX = 500;

export type GuestWriteResult =
	| {
			ok: true;
			id: string;
			/** Done, but the guest wasn't emailed: why. */
			emailNote?: string;
	  }
	| {
			ok: false;
			message: string;
			/** Problems by field id; "ticket" and "code" for those two. */
			problems?: Record<string, string>;
			/** Over capacity: the same call with force true goes ahead. */
			confirm?: boolean;
			/** And the ticket keeps a waiting list: they can join it instead. */
			waitlist?: boolean;
			/** The guest who already has this email. */
			existingId?: string;
	  };

const NOT_ALLOWED =
	"You can’t change guests on this event. Ask its owner or an admin for the Organizer role.";

/** Thrown inside a transaction to end it, writing nothing, with a result. */
class Refused extends Error {
	constructor(readonly result: GuestWriteResult) {
		super("refused");
	}
}

async function formOf(tx: Tx, eventId: string): Promise<FormField[]> {
	const rows = await tx.formField.findMany({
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
	const read = readForm(rows);
	return read.ok ? read.fields : [];
}

/**
 * Places left on the ticket and at the event, if adding one guest would
 * pass either: the words to ask "add anyway?" with. Null when there's room.
 *
 * Read without a lock, so only for asking first. The database refuses a
 * place past either limit, under a lock on the event, unless the organizer
 * answered yes (allowPastLimits).
 */
async function overCapacity(
	tx: Tx,
	eventId: string,
	ticketTypeId: string,
): Promise<string | null> {
	const event = await tx.event.findUnique({
		where: { id: eventId },
		select: {
			capacity: true,
			ticketTypes: {
				select: { id: true, name: true, capacity: true, registeredCount: true },
			},
		},
	});
	if (!event) return null;
	const ticket = event.ticketTypes.find((t) => t.id === ticketTypeId);
	if (ticket?.capacity != null && ticket.registeredCount >= ticket.capacity)
		return `${ticket.name} is full (${ticket.registeredCount} of ${ticket.capacity}).`;
	const total = event.ticketTypes.reduce(
		(sum, t) => sum + t.registeredCount,
		0n,
	);
	if (event.capacity != null && total >= event.capacity)
		return `The event is full (${total} of ${event.capacity}).`;
	return null;
}

async function checked(
	tx: Tx,
	eventId: string,
	input: GuestFormValues,
	selfId: string | null,
) {
	const event = await tx.event.findUnique({
		where: { id: eventId },
		select: { timeZone: true, ticketTypes: { select: { id: true } } },
	});
	if (!event) throw new Refused({ ok: false, message: NOT_ALLOWED });
	if (!event.ticketTypes.some((t) => t.id === input.ticketTypeId))
		throw new Refused({
			ok: false,
			message: "Choose a ticket.",
			problems: { ticket: "Choose a ticket." },
		});
	const fields = await formOf(tx, eventId);
	const today = utcToZoned(new Date(), event.timeZone ?? "UTC").date;
	// Editing: a name from before the name rules stays, if left as it is.
	const stored = selfId
		? await tx.registration.findUnique({
				where: { id: selfId },
				select: { attendeeName: true },
			})
		: null;
	const submission = readSubmission(
		fields,
		input,
		input.ticketTypeId,
		today,
		stored?.attendeeName ?? null,
	);
	if (!submission.ok)
		throw new Refused({
			ok: false,
			message: submission.message,
			problems: submission.problems,
		});

	const emailField = fields.find((f) => f.core === "email");
	// One place per email at an event, as the team adds them.
	const existing = await tx.registration.findFirst({
		where: {
			eventId,
			attendeeEmail: submission.email,
			status: { not: "cancelled" },
			...(selfId ? { id: { not: selfId } } : {}),
		},
		select: { id: true, attendeeName: true },
	});
	if (existing)
		throw new Refused({
			ok: false,
			message: `${submission.email} is already a guest (${existing.attendeeName}).`,
			existingId: existing.id,
			...(emailField
				? { problems: { [emailField.id]: "Already a guest." } }
				: {}),
		});

	// The blocklist: the email by the database itself; phone answers here.
	// Like the email, it guards a new number, not one a guest already gave
	// before it was blocked: editing them must still work.
	const kept = new Set(
		selfId
			? (
					await tx.registrationAnswer.findMany({
						where: { registrationId: selfId },
						select: { value: true },
					})
				).flatMap((row) => (typeof row.value === "string" ? [row.value] : []))
			: [],
	);
	const phones = submission.rows
		.filter((row) => fields.find((f) => f.id === row.fieldId)?.kind === "phone")
		.map((row) => String(row.value))
		.filter((phone) => !kept.has(phone));

	if (phones.length > 0) {
		const blocked = await tx.blockedContact.findFirst({
			where: { eventId, kind: "phone", value: { in: phones } },
			select: { value: true },
		});
		if (blocked)
			throw new Refused({
				ok: false,
				message: `${blocked.value} is on this event’s blocklist.`,
			});
	}
	return submission;
}

/**
 * `anyway` asks to go past a limit that filled between the check and the
 * write, e.g. "Invite anyway?"; yes sends the same call with force.
 */
function failure(
	error: unknown,
	emailFieldId?: string,
	anyway?: string,
): GuestWriteResult | null {
	if (error instanceof Refused) return error.result;
	const full = pastLimit(error);
	if (full)
		return anyway
			? { ok: false, confirm: true, message: `${fullNow(full)} ${anyway}` }
			: { ok: false, message: fullNow(full) };
	if (notAllowedPastLimits(error)) return { ok: false, message: NOT_ALLOWED };
	const text = error instanceof Error ? error.message : "";
	if (/upload: not ready/.test(text))
		return {
			ok: false,
			message:
				"A file didn’t finish uploading. Remove it, add it again, then save.",
		};
	if (/blocked contact/.test(text))
		return {
			ok: false,
			message: "That email is on this event’s blocklist.",
			...(emailFieldId
				? { problems: { [emailFieldId]: "On the blocklist." } }
				: {}),
		};
	if (
		error instanceof Prisma.PrismaClientKnownRequestError &&
		error.code === "P2002"
	)
		return {
			ok: false,
			message: "That ticket code is taken. Choose another.",
			problems: { code: "Taken. Choose another." },
		};
	if (/refund: refunded place/.test(text))
		return {
			ok: false,
			message:
				"Their place was refunded, so it can’t be given back. They can book again.",
		};
	if (/payment not recorded/.test(text))
		return {
			ok: false,
			message: CHOOSE_PAYMENT,
			problems: { payment: CHOOSE_PAYMENT },
		};
	if (/row-level security|permission denied/.test(text))
		return { ok: false, message: NOT_ALLOWED };
	return null;
}

const CHOOSE_PAYMENT = "Choose how they paid.";

/**
 * What to store of how they paid, for the ticket they'll hold: nothing on a
 * free ticket; on a paid one, the choice checked. `needed` refuses none
 * (a new guest with a place); otherwise none leaves what is stored alone.
 */
async function paymentFor(
	tx: Tx,
	eventId: string,
	ticketTypeId: string,
	payment: OfflinePaymentInput | null | undefined,
	needed: boolean,
): Promise<{ paidHow: string | null; paidAmountMinor: bigint | null } | null> {
	const ticket = await tx.ticketType.findFirst({
		where: { id: ticketTypeId, eventId },
		select: { priceMinor: true },
	});
	if (!ticket || ticket.priceMinor === 0n)
		return { paidHow: null, paidAmountMinor: null };
	if (!payment) {
		if (!needed) return null;
		throw new Refused({
			ok: false,
			message: CHOOSE_PAYMENT,
			problems: { payment: CHOOSE_PAYMENT },
		});
	}
	const read = readOfflinePayment(payment);
	if (!read.ok)
		throw new Refused({
			ok: false,
			message: read.message,
			problems: { payment: read.message },
		});
	return { paidHow: read.value.how, paidAmountMinor: read.value.amountMinor };
}

async function storeAnswers(
	tx: Tx,
	eventId: string,
	registrationId: string,
	rows: {
		fieldId: string;
		value: string | string[] | boolean;
		otherText: string | null;
	}[],
) {
	// A file answer must name a checked upload of this question, new or
	// already this guest's (the old one is let go when the answer changes).
	await tx.$executeRaw`SELECT app.require_form_uploads(${eventId}::uuid, ${JSON.stringify(
		rows.map((row) => ({ field_id: row.fieldId, value: row.value })),
	)}::jsonb, ${registrationId}::uuid)`;
	// The whole submission replaces the last one: a question now hidden, or
	// now blank, loses its old answer.
	await tx.registrationAnswer.deleteMany({ where: { registrationId } });
	if (rows.length > 0)
		await tx.registrationAnswer.createMany({
			data: rows.map((row) => ({
				registrationId,
				eventId,
				fieldId: row.fieldId,
				value: row.value as Prisma.InputJsonValue,
				otherText: row.otherText,
			})),
		});
}

/**
 * Adds a guest the team invites, with their answers, on a ticket, with an
 * optional ticket code of the team's own. A full ticket or event asks
 * first; `force` goes ahead.
 */
export async function inviteGuest(
	eventId: string,
	input: GuestFormValues & {
		code: string | null;
		force: boolean;
		/** Onto the ticket's waiting list, with no place yet. */
		waitlist?: boolean;
	},
): Promise<GuestWriteResult> {
	// A guest is someone else: the button sent them to set up two-step
	// sign-in first; this is for an action reached some other way.
	const user = await bringingPeopleIn("/dashboard");
	if (!recordId.safeParse(eventId).success)
		return { ok: false, message: NOT_ALLOWED };

	const slow = await limited("event.write", { user: user.id });
	if (slow) return { ok: false, message: slow.message };
	let emailFieldId: string | undefined;
	try {
		const id = await asUser(user, async (tx) => {
			emailFieldId = (await formOf(tx, eventId)).find(
				(f) => f.core === "email",
			)?.id;
			const submission = await checked(tx, eventId, input, null);
			let code: string | undefined;
			if (input.code?.trim()) {
				const normalized = normalizeTicketCode(input.code);
				if (!normalized.ok)
					throw new Refused({
						ok: false,
						message: normalized.message,
						problems: { code: normalized.message },
					});
				code = normalized.code;
			}
			const waitlisted = input.waitlist === true;
			if (!input.force && !waitlisted) {
				const full = await overCapacity(tx, eventId, input.ticketTypeId);
				if (full) {
					const ticket = await tx.ticketType.findFirst({
						where: { id: input.ticketTypeId, eventId },
						select: { waitlistEnabled: true },
					});
					const waitlist = ticket?.waitlistEnabled === true;
					throw new Refused({
						ok: false,
						confirm: true,
						...(waitlist ? { waitlist } : {}),
						message: waitlist
							? `${full} Add them to the waiting list, or invite them anyway?`
							: `${full} Invite anyway?`,
					});
				}
			}
			// They said invite anyway: the database lets this one past, and
			// records it.
			// On a paid ticket a place needs saying how it was paid; on the
			// waiting list, not yet.
			const paid = await paymentFor(
				tx,
				eventId,
				input.ticketTypeId,
				input.payment,
				!waitlisted,
			);
			if (input.force && !waitlisted) await allowPastLimits(tx, eventId);
			const created = await tx.registration.create({
				data: {
					eventId,
					ticketTypeId: input.ticketTypeId,
					attendeeName: submission.name,
					attendeeEmail: submission.email,
					status: waitlisted ? "waitlisted" : "confirmed",
					source: "invite",
					...(paid ?? {}),
					...(code ? { ticketCode: code } : {}),
				},
				select: { id: true },
			});
			await storeAnswers(tx, eventId, created.id, submission.rows);
			return created.id;
		});
		revalidatePath("/dashboard/[event]/guests", "page");
		return { ok: true, id };
	} catch (error) {
		const result = failure(error, emailFieldId, "Invite anyway?");
		if (result) return result;
		throw error;
	}
}

/** What Edit submission starts from: the guest's answers as the form holds them. */
export async function guestFormValues(
	eventId: string,
	registrationId: string,
): Promise<
	| (GuestFormValues & {
			name: string;
			/** Their files, so file answers show names. */
			files: { id: string; name: string; bytes: number }[];
	  })
	| null
> {
	const user = await actingUser();
	if (
		!recordId.safeParse(eventId).success ||
		!recordId.safeParse(registrationId).success
	)
		return null;
	return asUser(user, async (tx) => {
		const guest = await tx.registration.findFirst({
			where: { id: registrationId, eventId },
			select: {
				attendeeName: true,
				attendeeEmail: true,
				ticketTypeId: true,
				paidHow: true,
				paidAmountMinor: true,
				answers: { select: { fieldId: true, value: true, otherText: true } },
			},
		});
		if (!guest) return null;
		const fields = await formOf(tx, eventId);
		const files = await tx.formUpload.findMany({
			where: { registrationId, status: "ready" },
			select: { id: true, name: true, bytes: true },
		});
		const answers: Record<string, Answer> = {};
		const other: Record<string, string> = {};
		for (const row of guest.answers) {
			answers[row.fieldId] = row.value as Answer;
			if (row.otherText) other[row.fieldId] = row.otherText;
		}
		for (const field of fields) {
			if (field.core === "name") answers[field.id] = guest.attendeeName;
			if (field.core === "email") answers[field.id] = guest.attendeeEmail;
		}
		return {
			name: guest.attendeeName,
			ticketTypeId: guest.ticketTypeId,
			answers,
			other,
			files,
			payment: guest.paidHow
				? {
						how: guest.paidHow,
						amount:
							guest.paidAmountMinor === null
								? ""
								: minorToDecimal(guest.paidAmountMinor).replace(/\.00$/, ""),
					}
				: null,
		};
	});
}

/** Corrects a guest's answers, name, email or ticket, and records who did. */
export async function editGuest(
	eventId: string,
	registrationId: string,
	input: GuestFormValues & { force: boolean },
): Promise<GuestWriteResult> {
	const user = await actingUser();
	if (
		!recordId.safeParse(eventId).success ||
		!recordId.safeParse(registrationId).success
	)
		return { ok: false, message: NOT_ALLOWED };

	const slow = await limited("event.write", { user: user.id });
	if (slow) return { ok: false, message: slow.message };
	let emailFieldId: string | undefined;
	try {
		await asUser(user, async (tx) => {
			emailFieldId = (await formOf(tx, eventId)).find(
				(f) => f.core === "email",
			)?.id;
			const before = await tx.registration.findFirst({
				where: { id: registrationId, eventId },
				select: {
					ticketTypeId: true,
					status: true,
					attendeeEmail: true,
					attendeeName: true,
					source: true,
					paidHow: true,
					paidAmountMinor: true,
				},
			});
			if (!before)
				throw new Refused({ ok: false, message: "That guest was not found." });
			const submission = await checked(tx, eventId, input, registrationId);
			const moving =
				before.ticketTypeId !== input.ticketTypeId &&
				before.status === "confirmed";
			if (moving && !input.force) {
				const full = await overCapacity(tx, eventId, input.ticketTypeId);
				if (full)
					throw new Refused({
						ok: false,
						confirm: true,
						message: `${full} Move them anyway?`,
					});
			}
			// Only guests the team added say how they paid; one who paid
			// online has their order.
			const paid =
				before.source === "invite" || before.source === "bulk"
					? await paymentFor(
							tx,
							eventId,
							input.ticketTypeId,
							input.payment,
							false,
						)
					: null;
			if (moving && input.force) await allowPastLimits(tx, eventId);
			const { count } = await tx.registration.updateMany({
				where: { id: registrationId, eventId },
				data: {
					attendeeName: submission.name,
					attendeeEmail: submission.email,
					ticketTypeId: input.ticketTypeId,
					...(paid ?? {}),
				},
			});
			if (count === 0) throw new Refused({ ok: false, message: NOT_ALLOWED });
			// Which answers change, by question: what the record names.
			const previous = new Map(
				(
					await tx.registrationAnswer.findMany({
						where: { registrationId },
						select: { fieldId: true, value: true, otherText: true },
					})
				).map((row) => [
					row.fieldId,
					JSON.stringify([row.value, row.otherText]),
				]),
			);
			const next = new Map(
				submission.rows.map((row) => [
					row.fieldId,
					JSON.stringify([row.value, row.otherText]),
				]),
			);
			const changedAnswers = [
				...new Set([...previous.keys(), ...next.keys()]),
			].filter((fieldId) => previous.get(fieldId) !== next.get(fieldId));
			await storeAnswers(tx, eventId, registrationId, submission.rows);
			await tx.auditLog.create({
				data: {
					eventId,
					action: "guest.edit",
					targetId: registrationId,
					details: {
						...(before.attendeeEmail !== submission.email
							? { email: [before.attendeeEmail, submission.email] }
							: {}),
						...(before.attendeeName !== submission.name
							? { name: [before.attendeeName, submission.name] }
							: {}),
						...(before.ticketTypeId !== input.ticketTypeId
							? { ticket: [before.ticketTypeId, input.ticketTypeId] }
							: {}),
						// What the organizer says they were paid: a record of money.
						...(paid &&
						(paid.paidHow !== before.paidHow ||
							paid.paidAmountMinor !== before.paidAmountMinor)
							? {
									payment: [
										[
											before.paidHow,
											before.paidAmountMinor?.toString() ?? null,
										],
										[paid.paidHow, paid.paidAmountMinor?.toString() ?? null],
									],
								}
							: {}),
						// Which questions changed, not their answers: name and email are
						// recorded in full, being who the guest is; answers stay in their table.
						...(changedAnswers.length > 0 ? { answers: changedAnswers } : {}),
					},
				},
			});
		});
		revalidatePath("/dashboard/[event]/guests", "page");
		return { ok: true, id: registrationId };
	} catch (error) {
		const result = failure(error, emailFieldId, "Move them anyway?");
		if (result) return result;
		throw error;
	}
}

/**
 * Cancels a guest's place, or gives one: back to someone cancelled, or to
 * someone on the waiting list. Cancelled guests leave the list and the
 * counts, keep their answers, and can be restored; giving a place on a full
 * ticket asks first.
 */
export async function setCancelled(
	eventId: string,
	registrationId: string,
	cancelled: boolean,
	force = false,
	/** Cancelling: email the guest (on by default, as Luma's), with the
	 * team's own words if any. */
	notice: { email: boolean; message: string } = { email: true, message: "" },
): Promise<GuestWriteResult> {
	const user = await actingUser();
	if (
		!recordId.safeParse(eventId).success ||
		!recordId.safeParse(registrationId).success
	)
		return { ok: false, message: NOT_ALLOWED };

	const message = notice.message.trim().slice(0, CANCEL_MESSAGE_MAX);
	const slow = await limited("event.write", { user: user.id });
	if (slow) return { ok: false, message: slow.message };
	let told: GuestCancelEmail | null = null;
	let replyTo: string | null = null;
	try {
		await asUser(user, async (tx) => {
			const guest = await tx.registration.findFirst({
				where: { id: registrationId, eventId },
				select: {
					status: true,
					ticketTypeId: true,
					attendeeName: true,
					attendeeEmail: true,
					ticketType: { select: { name: true } },
					event: {
						select: {
							title: true,
							startsAt: true,
							timeZone: true,
							host: { select: { email: true } },
						},
					},
				},
			});
			if (!guest)
				throw new Refused({ ok: false, message: "That guest was not found." });
			const want = cancelled ? "cancelled" : "confirmed";
			if (guest.status === want) return;
			if (!cancelled && !force) {
				const full = await overCapacity(tx, eventId, guest.ticketTypeId);
				if (full)
					throw new Refused({
						ok: false,
						confirm: true,
						message: `${full} Give them a place anyway?`,
					});
			}
			if (!cancelled && force) await allowPastLimits(tx, eventId);
			const { count } = await tx.registration.updateMany({
				where: { id: registrationId, eventId },
				data: { status: cancelled ? "cancelled" : "confirmed" },
			});
			if (count === 0) throw new Refused({ ok: false, message: NOT_ALLOWED });
			await tx.auditLog.create({
				data: {
					eventId,
					action: cancelled
						? "guest.cancel"
						: guest.status === "waitlisted"
							? "guest.admit"
							: "guest.restore",
					targetId: registrationId,
					...(cancelled
						? { details: { emailed: notice.email, message: message !== "" } }
						: {}),
				},
			});
			if (cancelled && notice.email) {
				told = {
					eventTitle: guest.event.title,
					ticketName: guest.ticketType.name,
					when: whenText(guest.event.startsAt, guest.event.timeZone),
					guestName: guest.attendeeName,
					guestEmail: guest.attendeeEmail,
					wasWaiting: guest.status === "waitlisted",
					message: message || null,
				};
				replyTo = guest.event.host.email;
			}
		});
		revalidatePath("/dashboard/[event]/guests", "page");
		// A place freed: the waiting list moves.
		if (cancelled) after(() => runWaitlist(eventId));
		const email = told as GuestCancelEmail | null;
		const host = replyTo as string | null;
		if (email) {
			if (!emailConfigured())
				return { ok: true, id: registrationId, emailNote: EMAIL_NOT_SET_UP };
			const wait = await limited("guest.cancel_email", {
				email: email.guestEmail,
			});
			const sent = wait
				? { ok: false as const }
				: await sendEventEmail(eventId, {
						to: email.guestEmail,
						subject: byTeamSubject(email),
						html: byTeamHtml(email),
						text: byTeamText(email),
						...(host ? { replyTo: host } : {}),
						idempotencyKey: `team-cancel:${registrationId}:${Date.now()}`,
					});
			if (!sent.ok)
				return {
					ok: true,
					id: registrationId,
					emailNote: `Cancelled, but the email to ${email.guestEmail} didn’t send.`,
				};
		}
		return { ok: true, id: registrationId };
	} catch (error) {
		const result = failure(error, undefined, "Give them a place anyway?");
		if (result) return result;
		throw error;
	}
}

/**
 * Offers someone on the waiting list a place (Manual, or again after their
 * offer lapsed): it's held for them for the ticket's offer hours and they're
 * emailed a link to claim or pay for it. Only with a place free for them,
 * as Accelevents' release: to go past the limit, give them a place instead.
 */
export async function offerPlace(
	eventId: string,
	registrationId: string,
): Promise<GuestWriteResult> {
	const user = await actingUser();
	if (
		!recordId.safeParse(eventId).success ||
		!recordId.safeParse(registrationId).success
	)
		return { ok: false, message: NOT_ALLOWED };

	const slow = await limited("event.write", { user: user.id });
	if (slow) return { ok: false, message: slow.message };
	try {
		await asUser(
			user,
			(tx) => tx.$queryRaw`SELECT app.offer_place(${registrationId}::uuid)`,
		);
	} catch (error) {
		const text = error instanceof Error ? error.message : "";
		if (/waitlist: no room/.test(text))
			return {
				ok: false,
				message:
					"No place is free on this ticket. Raise its limit, or give them a place anyway.",
			};
		if (/waitlist: not waiting/.test(text))
			return { ok: false, message: "They’re no longer on the waiting list." };
		if (/not allowed/.test(text)) return { ok: false, message: NOT_ALLOWED };
		throw error;
	}
	revalidatePath("/dashboard/[event]/guests", "page");
	// The offer is emailed with any others due.
	after(() => runWaitlist(eventId));
	return { ok: true, id: registrationId };
}

export type BulkPlaceResult =
	| {
			ok: true;
			/** Places changed. */
			done: number;
			/** Paid guests left as they are: refunds go through Finance. */
			paid: number;
			/** Already as asked, so nothing to do. */
			already: number;
			/** Not done, and why, by name. */
			failed: { name: string; reason: string }[];
			/** Done, but their email didn't go. */
			unemailed: number;
	  }
	| { ok: false; message: string };

/** The most guests one bulk place change takes: a page of the list. */
const BULK_PLACES = 50;

/**
 * Cancels (or gives) places for the selected guests, one by one through
 * setCancelled, so each is checked, audited and emailed exactly as a single
 * change is. A paid place is never cancelled in bulk: cancelling keeps the
 * money, so those guests are left for a refund on Finance, which cancels
 * their place with it. Giving a place never goes past a ticket's limit in
 * bulk; the guest panel's "anyway" is for that.
 */
async function changePlaces(
	eventId: string,
	registrationIds: string[],
	cancelled: boolean,
	notice: { email: boolean; message: string },
): Promise<BulkPlaceResult> {
	const user = await actingUser();
	const ids = [...new Set(registrationIds)];
	if (
		!recordId.safeParse(eventId).success ||
		ids.length === 0 ||
		ids.length > BULK_PLACES ||
		!ids.every((id) => recordId.safeParse(id).success)
	)
		return {
			ok: false,
			message: `Choose 1 to ${BULK_PLACES} guests at a time.`,
		};
	const guests = await asUser(user, (tx) =>
		tx.registration.findMany({
			where: { id: { in: ids }, eventId },
			select: { id: true, attendeeName: true, status: true, source: true },
		}),
	);
	let done = 0;
	let paid = 0;
	let already = 0;
	let unemailed = 0;
	const failed: { name: string; reason: string }[] = [];
	for (const guest of guests) {
		const want = cancelled ? "cancelled" : "confirmed";
		if (guest.status === want) {
			already++;
			continue;
		}
		if (cancelled && guest.source === "paid") {
			paid++;
			continue;
		}
		// An application gets a place only by being accepted.
		if (
			!cancelled &&
			(guest.status === "pending" || guest.status === "rejected")
		) {
			failed.push({
				name: guest.attendeeName,
				reason: "accept their application instead",
			});
			continue;
		}
		const result = await setCancelled(
			eventId,
			guest.id,
			cancelled,
			false,
			notice,
		);
		if (result.ok) {
			done++;
			if (result.emailNote) unemailed++;
		} else
			failed.push({
				name: guest.attendeeName,
				reason: result.confirm
					? "no place free on their ticket"
					: result.message.replace(/\.$/, ""),
			});
	}
	return { ok: true, done, paid, already, failed, unemailed };
}

/** Cancels the selected guests' places; paid places are left for Finance. */
export async function cancelPlaces(
	eventId: string,
	registrationIds: string[],
	notice: { email: boolean; message: string },
): Promise<BulkPlaceResult> {
	return changePlaces(eventId, registrationIds, true, notice);
}

/** Gives places to selected guests on the waiting list or cancelled. */
export async function givePlaces(
	eventId: string,
	registrationIds: string[],
): Promise<BulkPlaceResult> {
	return changePlaces(eventId, registrationIds, false, {
		email: false,
		message: "",
	});
}
