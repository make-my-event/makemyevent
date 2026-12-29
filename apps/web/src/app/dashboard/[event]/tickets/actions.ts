"use server";

import {
	checkPresentation,
	checkTicket,
	couponTicketProblem,
	type PresentationField,
	presentationInput,
	readForm,
	recordId,
	type TicketField,
	ticketInput,
} from "@makemyevent/core";
import { Prisma, type Tx } from "@makemyevent/db";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { after } from "next/server";
import { publicPageChanged } from "@/lib/public-event";
import { asUser } from "@/lib/db";
import { limited } from "@/lib/rate-limit";
import { actingUser } from "@/lib/require-user";
import { removeImages } from "@/lib/storage";
import { runWaitlist } from "@/lib/waitlist";

/**
 * The Tickets section's writes, as the person signed in, under row-level
 * security: those who manage the event. The database holds every rule again
 * (the tickets migration); these turn its answers into words.
 */

export type TicketResult =
	| { ok: true; id: string }
	| {
			ok: false;
			field: TicketField | PresentationField | null;
			message: string;
	  };

/** The editor's whole ticket: its settings, and how it is presented. */
const editorInput = ticketInput.extend({ presentation: presentationInput });

const NOT_ALLOWED =
	"You can’t change this event’s tickets. Ask its owner or an admin for the Organizer role.";
/** Plenty for any event, and a bound on what one list draws. */
const TICKETS_MAX = 30;

function refused(message = NOT_ALLOWED): TicketResult {
	return { ok: false, field: null, message };
}

function refresh(eventId: string) {
	publicPageChanged(eventId);
	revalidatePath("/dashboard/[event]/tickets", "page");
	revalidatePath("/dashboard/[event]/guests", "page");
	revalidatePath("/dashboard/[event]/overview", "page");
}

/** What the database said, in words; null for anything else. */
function failure(error: unknown): TicketResult | null {
	const text = error instanceof Error ? error.message : "";
	if (/ticket over event capacity/.test(text))
		return {
			ok: false,
			field: "capacity",
			message: "A ticket can’t have more places than the whole event.",
		};
	if (/paid ticket needs a phone question/.test(text))
		return {
			ok: false,
			field: "price",
			message: PHONE_NEEDED,
		};
	if (/ticket_types_paid_price/.test(text))
		return {
			ok: false,
			field: "price",
			message: "Enter a price from ₹10 to ₹10,00,000.",
		};
	if (/ticket_types_regular_price/.test(text))
		return {
			ok: false,
			field: "regularPrice",
			message: "Make the regular price more than the ticket’s price.",
		};
	if (/ticket: release (loop|not this event)/.test(text))
		return {
			ok: false,
			field: "showAfter",
			message: "That ticket already waits for this one. Choose another.",
		};
	if (
		/ticket: (one question per event|question|answer not an option)/.test(text)
	)
		return {
			ok: false,
			field: "showIf",
			message:
				"The form changed while you were editing. Reload the page and choose the question again.",
		};
	if (/ticket_types_approval/.test(text))
		return {
			ok: false,
			field: "needsApproval",
			message:
				"A ticket that needs approval takes one place a booking and has no waiting list.",
		};
	if (/ticket_types_available/.test(text))
		return {
			ok: false,
			field: "availableUntil",
			message: "It has to stop being available after it starts.",
		};
	if (/row-level security|permission denied/.test(text)) return refused();
	if (
		error instanceof Prisma.PrismaClientKnownRequestError &&
		error.code === "P2003"
	)
		return refused(
			"Guests hold this ticket, so it can’t be deleted. Close its sales instead.",
		);
	return null;
}

const ISO_DAY = (d: Date) => d.toISOString().slice(0, 10);

const PHONE_NEEDED =
	"A paid ticket needs a required phone question that every guest sees: the payment gateway asks for a mobile number. Make the phone question required in Form builder.";

/** A new ticket at the end of the list, ready to be named. */
export async function createTicket(eventId: string): Promise<TicketResult> {
	const user = await actingUser();
	if (!recordId.safeParse(eventId).success) return refused();
	const slow = await limited("event.write", { user: user.id });
	if (slow) return refused(slow.message);
	try {
		const id = await asUser(user, async (tx) => {
			const held = await tx.ticketType.findMany({
				where: { eventId },
				select: { position: true },
			});
			if (held.length >= TICKETS_MAX) return null;
			const position = held.reduce((m, t) => Math.max(m, t.position + 1), 0);
			const created = await tx.ticketType.create({
				data: { eventId, name: "New ticket", position },
				select: { id: true },
			});
			return created.id;
		});
		if (!id) return refused(`An event can have up to ${TICKETS_MAX} tickets.`);
		refresh(eventId);
		return { ok: true, id };
	} catch (error) {
		const result = failure(error);
		if (result) return result;
		throw error;
	}
}

const ticketOrder = z
	.array(recordId)
	.min(1)
	.max(TICKETS_MAX)
	.refine((ids) => new Set(ids).size === ids.length);

export type OrderResult = { ok: true } | { ok: false; message: string };

/**
 * The list's new order, from a drag on Tickets: every ticket of the event,
 * each once, top first. Written in one transaction; the public page and
 * every list that sorts by position follow. A list that changed meanwhile
 * (a ticket added or deleted) is refused, so nothing is dropped from it.
 */
export async function reorderTickets(
	eventId: string,
	ids: unknown,
): Promise<OrderResult> {
	const user = await actingUser();
	const order = ticketOrder.safeParse(ids);
	if (!recordId.safeParse(eventId).success || !order.success)
		return { ok: false, message: "That order could not be saved." };
	const slow = await limited("event.write", { user: user.id });
	if (slow) return { ok: false, message: slow.message };

	const CHANGED =
		"The tickets changed meanwhile. Reload the page and try again.";
	try {
		const result = await asUser(user, async (tx) => {
			const held = await tx.ticketType.findMany({
				where: { eventId },
				select: { id: true },
			});
			const known = new Set(held.map((t) => t.id));
			if (
				held.length !== order.data.length ||
				!order.data.every((id) => known.has(id))
			)
				return CHANGED;
			for (const [position, id] of order.data.entries()) {
				const { count } = await tx.ticketType.updateMany({
					where: { id, eventId },
					data: { position },
				});
				// Row-level security hides the row from those who can't manage
				// the event: undo everything rather than save half an order.
				if (count === 0) throw new Error("permission denied");
			}
			return null;
		});
		if (result) return { ok: false, message: result };
	} catch (error) {
		const text = error instanceof Error ? error.message : "";
		if (/row-level security|permission denied/.test(text))
			return { ok: false, message: NOT_ALLOWED };
		throw error;
	}
	refresh(eventId);
	return { ok: true };
}

/** Everything the editor holds, checked, then saved together. */
export async function saveTicket(
	eventId: string,
	ticketId: string,
	raw: unknown,
): Promise<TicketResult> {
	const user = await actingUser();
	const parsed = editorInput.safeParse(raw);
	if (
		!recordId.safeParse(eventId).success ||
		!recordId.safeParse(ticketId).success ||
		!parsed.success
	)
		return refused("That change could not be made.");
	const slow = await limited("event.write", { user: user.id });
	if (slow) return refused(slow.message);

	try {
		const outcome = await asUser(user, async (tx) => {
			const found = await tx.ticketType.findFirst({
				where: { id: ticketId, eventId },
				select: {
					registeredCount: true,
					event: {
						select: {
							capacity: true,
							currency: true,
							timeZone: true,
							days: { select: { id: true, day: true } },
						},
					},
				},
			});
			if (!found) return refused("That ticket was not found.");
			const days = found.event.days.map((d) => ({
				id: d.id,
				day: ISO_DAY(d.day),
			}));
			const checked = checkTicket(parsed.data, {
				eventCapacity:
					found.event.capacity === null ? null : Number(found.event.capacity),
				eventDays: days.map((d) => d.day),
				sold: Number(found.registeredCount),
				timeZone: found.event.timeZone,
			});
			if (!checked.ok)
				return {
					ok: false,
					field: checked.field,
					message: checked.message,
				} as const;
			const v = checked.values;
			const others = await tx.ticketType.findMany({
				where: { eventId, NOT: { id: ticketId } },
				select: { id: true, showAfterTicketId: true, showIfFieldId: true },
			});
			const form = readForm(
				await tx.formField.findMany({
					where: { eventId, archivedAt: null },
					orderBy: { position: "asc" },
				}),
			);
			const shown = checkPresentation(parsed.data.presentation, {
				ticketId,
				priceMinor: v.priceMinor,
				tickets: others,
				fields: form.ok ? form.fields : [],
				questionInUse:
					others.find((t) => t.showIfFieldId !== null)?.showIfFieldId ?? null,
			});
			if (!shown.ok)
				return {
					ok: false,
					field: shown.field,
					message: shown.message,
				} as const;
			const p = shown.values;
			if (
				v.priceMinor > 0n &&
				found.event.currency !== null &&
				found.event.currency !== "INR"
			)
				return {
					ok: false,
					field: "price",
					message: "Paid tickets are priced in rupees (INR) for now.",
				} as const;
			// A live discount code must not leave this ticket under ₹10.
			if (v.priceMinor > 0n) {
				const codes = await tx.coupon.findMany({
					where: {
						eventId,
						active: true,
						OR: [{ endsAt: null }, { endsAt: { gt: new Date() } }],
						AND: {
							OR: [
								{ allTickets: true },
								{ tickets: { some: { ticketTypeId: ticketId } } },
							],
						},
					},
					select: { code: true, kind: true, value: true },
				});
				for (const c of codes) {
					const low = couponTicketProblem(
						c.kind === "amount" ? "amount" : "percent",
						c.value,
						[{ name: v.name, priceMinor: v.priceMinor }],
					);
					if (low)
						return {
							ok: false,
							field: "price",
							message: `At this price, the code ${c.code} would leave it under the ₹10 a paid ticket must cost. Change or turn off ${c.code} first, in Discount codes below.`,
						} as const;
				}
			}
			const { count } = await tx.ticketType.updateMany({
				where: { id: ticketId, eventId },
				data: {
					name: v.name,
					description: v.description,
					capacity: v.capacity === null ? null : BigInt(v.capacity),
					booking: v.booking,
					maxPerPerson: v.maxPerPerson,
					teamMin: v.teamMin,
					teamMax: v.teamMax,
					inviteOnly: v.inviteOnly,
					multiDay: v.multiDay,
					transferable: v.transferable,
					waitlistEnabled: v.waitlistEnabled,
					waitlistAfter: v.waitlistAfter,
					waitlistAuto: v.waitlistAuto,
					offerHours: v.offerHours,
					needsApproval: v.needsApproval,
					priceMinor: v.priceMinor,
					feePaidBy: v.feePaidBy,
					availableFrom: v.availableFrom,
					availableUntil: v.availableUntil,
					hideUnavailable: v.hideUnavailable,
					label: p.label,
					labelTone: p.labelTone,
					category: p.category,
					regularPriceMinor: p.regularPriceMinor,
					showAfterTicketId: p.showAfterTicketId,
					showIfFieldId: p.showIfFieldId,
					showIfOp: p.showIfOp,
					showIfValues: p.showIfValues,
				},
			});
			if (count === 0) return refused();
			await saveDays(tx, eventId, ticketId, days, v.days);
			return { ok: true, id: ticketId } as const;
		});
		if (outcome.ok) {
			refresh(eventId);
			// More places, or offers turned on: the waiting list moves.
			after(() => runWaitlist(eventId));
		}
		return outcome;
	} catch (error) {
		const result = failure(error);
		if (result) return result;
		throw error;
	}
}

/** The days it admits, in place of the ones before. */
async function saveDays(
	tx: Tx,
	eventId: string,
	ticketId: string,
	eventDays: { id: bigint; day: string }[],
	chosen: string[],
) {
	await tx.ticketTypeDay.deleteMany({ where: { ticketTypeId: ticketId } });
	const ids = eventDays.filter((d) => chosen.includes(d.day)).map((d) => d.id);
	if (ids.length > 0)
		await tx.ticketTypeDay.createMany({
			data: ids.map((eventDayId) => ({
				ticketTypeId: ticketId,
				eventDayId,
				eventId,
			})),
		});
}

/** Stops or restarts registering for one ticket; who holds it keeps it. */
export async function setTicketClosed(
	eventId: string,
	ticketId: string,
	closed: boolean,
): Promise<TicketResult> {
	const user = await actingUser();
	if (
		!recordId.safeParse(eventId).success ||
		!recordId.safeParse(ticketId).success ||
		typeof closed !== "boolean"
	)
		return refused();
	const slow = await limited("event.write", { user: user.id });
	if (slow) return refused(slow.message);
	const { count } = await asUser(user, (tx) =>
		tx.ticketType.updateMany({
			where: { id: ticketId, eventId },
			data: { closedAt: closed ? new Date() : null },
		}),
	);
	if (count === 0) return refused();
	refresh(eventId);
	return { ok: true, id: ticketId };
}

/**
 * Deletes a ticket no one holds. One that guests hold is closed instead, so
 * their passes keep working; and an event keeps at least one ticket.
 */
export async function deleteTicket(
	eventId: string,
	ticketId: string,
): Promise<TicketResult> {
	const user = await actingUser();
	if (
		!recordId.safeParse(eventId).success ||
		!recordId.safeParse(ticketId).success
	)
		return refused();
	const slow = await limited("event.write", { user: user.id });
	if (slow) return refused(slow.message);
	try {
		const outcome = await asUser(user, async (tx) => {
			const tickets = await tx.ticketType.count({ where: { eventId } });
			const holders = await tx.registration.count({
				where: { eventId, ticketTypeId: ticketId },
			});
			if (tickets <= 1)
				return refused(
					"An event needs at least one ticket. Add another first.",
				);
			if (holders > 0)
				return refused(
					"Guests hold this ticket, so it can’t be deleted. Close its sales instead.",
				);
			const design = await tx.ticketDesign.findUnique({
				where: { ticketTypeId: ticketId },
				select: { imagePath: true },
			});
			const { count } = await tx.ticketType.deleteMany({
				where: { id: ticketId, eventId },
			});
			if (count === 0) return refused();
			// Its own pass artwork, unless another ticket's design uses it too.
			const image = design?.imagePath ?? null;
			const shared =
				image &&
				(await tx.ticketDesign.count({ where: { eventId, imagePath: image } }));
			return {
				ok: true,
				id: ticketId,
				unused: image && !shared ? image : null,
			} as const;
		});
		if (!outcome.ok) return outcome;
		// Last, and only a file: a failure leaves it unused, nothing broken.
		if ("unused" in outcome && outcome.unused)
			await removeImages([outcome.unused]).catch(() => {});
		refresh(eventId);
		return { ok: true, id: outcome.id };
	} catch (error) {
		const result = failure(error);
		if (result) return result;
		throw error;
	}
}

/**
 * Makes the form's optional phone question required, so paid tickets can be
 * sold: the one-click answer on Tickets, instead of adding a second phone
 * question. Raises the form's version, so a Form builder open elsewhere
 * reloads rather than saving over it.
 */
export async function requirePhoneQuestion(
	eventId: string,
	fieldId: string,
): Promise<TicketResult> {
	const user = await actingUser();
	if (
		!recordId.safeParse(eventId).success ||
		!recordId.safeParse(fieldId).success
	)
		return refused();
	const slow = await limited("event.write", { user: user.id });
	if (slow) return refused(slow.message);
	try {
		const done = await asUser(user, async (tx) => {
			const { count } = await tx.formField.updateMany({
				where: { id: fieldId, eventId, kind: "phone", archivedAt: null },
				data: { required: true },
			});
			if (count === 0) return false;
			await tx.event.update({
				where: { id: eventId },
				data: { formVersion: { increment: 1 } },
				select: { id: true },
			});
			return true;
		});
		if (!done) return refused("That question has changed. Reload the page.");
	} catch (error) {
		const known = failure(error);
		if (known) return known;
		throw error;
	}
	refresh(eventId);
	revalidatePath("/dashboard/[event]/form-builder", "page");
	return { ok: true, id: fieldId };
}
