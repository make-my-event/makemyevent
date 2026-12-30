"use server";

import {
	type Answer,
	answerText,
	type FieldSettings,
	formatRupees,
	guestPaymentText,
	isFieldKind,
	recordId,
} from "@makemyevent/core";
import { Prisma } from "@makemyevent/db";
import { revalidatePath } from "next/cache";
import { asUser } from "@/lib/db";
import { limited } from "@/lib/rate-limit";
import { actingUser } from "@/lib/require-user";
import { checkInDay as today } from "../check-in-day";
import { forgetDoorCount } from "../scan-qr/door-count";

/**
 * The Guests tab's reads and writes beyond the list, each as the person
 * signed in, under row-level security: the whole team (volunteers too) sees
 * guests and checks them in; the database refuses anyone else.
 */

export type GuestDetail = {
	id: string;
	name: string;
	email: string;
	status: string;
	source: string;
	ticketName: string;
	ticketCode: string;
	registeredAt: string;
	/** When the pass was last emailed; null if never. */
	ticketSentAt: string | null;
	invitedBy: string | null;
	/**
	 * A guest the team added on a paid ticket: "Complimentary", "Paid ₹500 ·
	 * Cash" or "Payment not recorded". Null for anyone else.
	 */
	payment: string | null;
	/**
	 * Their paid place was refunded: "Refunded", "Refund on its way" or
	 * "Refund failed". Only those with finance access see it.
	 */
	refund: string | null;
	/** Booked together with others: "Ticket 2 of 3". */
	booking: string | null;
	/** Registered as a team: "Rockets: member 2 of 4". */
	team: string | null;
	/** Passed on by another guest: "Asha (asha@example.com)". */
	transferredFrom: string | null;
	/** On the waiting list and offered a place: held until then (live), or
	 * not claimed in time (lapsed); whether the offer email went. */
	offer: { until: string; lapsed: boolean; sent: boolean } | null;
	/** Needs approval: accepted, and the ticket's price (paid: accepting
	 * sends a link to pay). */
	approved: boolean;
	paidTicket: boolean;
	/** Confirmed: the group they're in (null for none), and whether the
	 * team put them there or out by hand. Null for anyone not confirmed. */
	group: { id: string | null; pinned: boolean } | null;
	/** Rejected: what they were told, and whether they may apply again. */
	rejection: { reason: string | null; resubmit: boolean } | null;
	/** Every decision on their application, oldest first. */
	reviews: {
		decision: "accepted" | "rejected" | "resubmitted";
		at: string;
		by: string | null;
		reason: string | null;
		resubmit: boolean;
	}[];
	checkIns: {
		at: string;
		/** Entered later than they arrived (a dated check-in): when. */
		addedAt: string | null;
		/** Check-out scan: when they were scanned out, if they're out now. */
		outAt: string | null;
		by: string | null;
		day: string | null;
		/** The door that let them in, when the event has doors. */
		door: string | null;
	}[];
	/** Goodies handed to them and not taken back, oldest first. */
	goodies: {
		id: string;
		name: string;
		units: number;
		at: string;
		by: string | null;
		day: string | null;
	}[];
	answers: {
		id: string;
		label: string;
		text: string;
		removed: boolean;
		/** A file answer the viewer may open: its upload and size. */
		file?: { id: string; bytes: number };
	}[];
};

const MAX_BATCH = 200;

/** One guest, for the panel: their ticket, check-ins and every answer. */
export async function getGuest(
	eventId: string,
	registrationId: string,
): Promise<GuestDetail | null> {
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
				id: true,
				attendeeName: true,
				attendeeEmail: true,
				status: true,
				source: true,
				ticketCode: true,
				createdAt: true,
				ticketSentAt: true,
				paidHow: true,
				paidAmountMinor: true,
				bookingId: true,
				bookingSeat: true,
				teamName: true,
				transferredFrom: {
					select: { attendeeName: true, attendeeEmail: true },
				},
				offerExpiresAt: true,
				offerSentAt: true,
				offerLapsedAt: true,
				approvedAt: true,
				groupId: true,
				groupPinned: true,
				reviewReason: true,
				resubmitAllowed: true,
				reviews: {
					orderBy: [{ createdAt: "asc" }, { id: "asc" }],
					select: {
						decision: true,
						createdAt: true,
						reason: true,
						resubmitAllowed: true,
						by: { select: { displayName: true } },
					},
				},
				refundPlaces: {
					take: 1,
					select: { refund: { select: { status: true } } },
				},
				ticketType: { select: { name: true, priceMinor: true } },
				invitedBy: { select: { displayName: true } },
				checkIns: {
					orderBy: { checkedInAt: "asc" },
					select: {
						checkedInAt: true,
						recordedAt: true,
						outAt: true,
						by: { select: { displayName: true } },
						eventDay: { select: { day: true } },
						door: { select: { name: true } },
					},
				},
				goodies: {
					where: { undoneAt: null },
					orderBy: { givenAt: "asc" },
					take: 100,
					select: {
						id: true,
						units: true,
						givenAt: true,
						goodie: { select: { name: true } },
						by: { select: { displayName: true } },
						eventDay: { select: { day: true } },
					},
				},
				answers: { select: { fieldId: true, value: true, otherText: true } },
			},
		});
		if (!guest) return null;
		// The form in order, archived questions after it: an answer to a
		// question since removed is still the guest's answer.
		const fields = await tx.formField.findMany({
			where: { eventId, core: null },
			orderBy: [
				{ archivedAt: { sort: "asc", nulls: "first" } },
				{ position: "asc" },
			],
			select: {
				id: true,
				kind: true,
				label: true,
				settings: true,
				archivedAt: true,
			},
		});
		// The online payment that gave this place: its own order, the booking's
		// (a group pays once, on its first place), or a waiting-list offer's.
		const paid = await tx.order.findFirst({
			where: {
				eventId,
				status: "paid",
				OR: [
					{ registrationId: guest.id },
					{ offerRegistrationId: guest.id },
					...(guest.bookingId
						? [{ registration: { bookingId: guest.bookingId } }]
						: []),
				],
			},
			orderBy: { paidAt: "desc" },
			select: { totalMinor: true, quantity: true, couponCode: true },
		});
		const answers = new Map(guest.answers.map((a) => [a.fieldId, a]));
		// Their files: only those who manage the event see these rows.
		const files = new Map(
			(
				await tx.formUpload.findMany({
					where: { registrationId: guest.id, status: "ready" },
					select: { id: true, name: true, bytes: true },
				})
			).map((f) => [f.id, f]),
		);
		const together = guest.bookingId
			? await tx.registration.count({
					// A place passed on counts once: as its new holder's.
					where: {
						eventId,
						bookingId: guest.bookingId,
						transferredTo: { is: null },
					},
				})
			: 0;
		return {
			id: guest.id,
			name: guest.attendeeName,
			email: guest.attendeeEmail,
			status: guest.status,
			source: guest.source,
			ticketName: guest.ticketType.name,
			ticketCode: guest.ticketCode,
			registeredAt: guest.createdAt.toISOString(),
			ticketSentAt: guest.ticketSentAt?.toISOString() ?? null,
			invitedBy: guest.invitedBy?.displayName ?? null,
			offer:
				guest.status === "waitlisted" && guest.offerExpiresAt
					? {
							until: guest.offerExpiresAt.toISOString(),
							lapsed:
								guest.offerLapsedAt !== null ||
								guest.offerExpiresAt.getTime() <= Date.now(),
							sent: guest.offerSentAt !== null,
						}
					: null,
			approved: guest.approvedAt !== null,
			group:
				guest.status === "confirmed"
					? { id: guest.groupId, pinned: guest.groupPinned }
					: null,
			paidTicket: guest.ticketType.priceMinor > 0n,
			rejection:
				guest.status === "rejected"
					? { reason: guest.reviewReason, resubmit: guest.resubmitAllowed }
					: null,
			reviews: guest.reviews.map((r) => ({
				decision:
					r.decision === "accepted" || r.decision === "rejected"
						? r.decision
						: "resubmitted",
				at: r.createdAt.toISOString(),
				by: r.by?.displayName ?? null,
				reason: r.reason,
				resubmit: r.resubmitAllowed,
			})),
			booking: guest.teamName
				? null
				: guest.bookingSeat && together > 1
					? `Ticket ${guest.bookingSeat} of ${together}, booked together`
					: null,
			team: guest.teamName
				? `${guest.teamName}: ${
						guest.bookingSeat === 1
							? "leader"
							: `member ${guest.bookingSeat ?? "?"}`
					} of ${together}`
				: null,
			transferredFrom: guest.transferredFrom
				? `${guest.transferredFrom.attendeeName} (${guest.transferredFrom.attendeeEmail})`
				: null,
			refund: (() => {
				const status = guest.refundPlaces[0]?.refund.status;
				return status === "succeeded"
					? "Refunded"
					: status === "pending"
						? "Refund on its way"
						: status === "failed"
							? "Refund failed: retry it on Finance"
							: null;
			})(),
			payment: paid
				? onlinePaymentText(paid)
				: guestPaymentText({
						source: guest.source,
						priceMinor: guest.ticketType.priceMinor,
						paidHow: guest.paidHow,
						paidAmountMinor: guest.paidAmountMinor,
					}),
			checkIns: guest.checkIns.map((c) => ({
				at: c.checkedInAt.toISOString(),
				addedAt:
					c.recordedAt.getTime() - c.checkedInAt.getTime() >= 60_000
						? c.recordedAt.toISOString()
						: null,
				outAt: c.outAt?.toISOString() ?? null,
				by: c.by?.displayName ?? null,
				day: c.eventDay ? c.eventDay.day.toISOString().slice(0, 10) : null,
				door: c.door?.name ?? null,
			})),
			goodies: guest.goodies.map((h) => ({
				id: h.id.toString(),
				name: h.goodie.name,
				units: h.units,
				at: h.givenAt.toISOString(),
				by: h.by?.displayName ?? null,
				day: h.eventDay ? h.eventDay.day.toISOString().slice(0, 10) : null,
			})),
			answers: fields.flatMap((field) => {
				const answer = answers.get(field.id);
				if (!isFieldKind(field.kind)) return [];
				const text = answer
					? answerText(
							{ kind: field.kind, settings: field.settings as FieldSettings },
							answer.value as Answer,
							answer.otherText,
							(upload) => files.get(upload)?.name,
						)
					: "";
				const file =
					field.kind === "file" && typeof answer?.value === "string"
						? files.get(answer.value)
						: undefined;
				// Removed questions only when this guest answered them.
				if (field.archivedAt && !text) return [];
				if (field.kind === "heading") return [];
				return [
					{
						id: field.id,
						label: field.label,
						text,
						removed: field.archivedAt !== null,
						...(file ? { file: { id: file.id, bytes: file.bytes } } : {}),
					},
				];
			}),
		};
	});
}

export type CheckInResult = { ok: true } | { ok: false; message: string };

function isDuplicate(error: unknown) {
	return (
		error instanceof Prisma.PrismaClientKnownRequestError &&
		error.code === "P2002"
	);
}

/** Lets one guest in, for today. Already in counts as done. */
export async function checkIn(
	eventId: string,
	registrationId: string,
	doorId?: string | null,
): Promise<CheckInResult> {
	return checkInMany(eventId, [registrationId], doorId);
}

/**
 * Lets guests in, for today, all or none. Guests already in are left as
 * they are; a cancelled guest, or anyone not on this event, is refused by
 * the database.
 */
export async function checkInMany(
	eventId: string,
	registrationIds: string[],
	/**
	 * The door this device's scanner is at, if any: with doors on, it's
	 * recorded (an assigned volunteer's own door is, whatever this says).
	 * A door removed since is dropped rather than failing the check-in.
	 */
	doorId?: string | null,
	/**
	 * When they arrived, if earlier than now (ISO time): only an organizer's
	 * is kept, and counts for the event day it falls on, so a guest let in
	 * days ago can be checked in late. The database holds the limits (a day
	 * the event ran, never the future) whatever is sent here.
	 */
	arrivedAt?: string | null,
): Promise<CheckInResult> {
	const user = await actingUser();
	const ids = [...new Set(registrationIds)];
	const arrived = arrivedAt ? new Date(arrivedAt) : null;
	if (
		arrived &&
		(Number.isNaN(arrived.getTime()) || arrived.getTime() > Date.now() + 60_000)
	)
		return {
			ok: false,
			message: "Choose an arrival time that isn’t later than now.",
		};
	if (
		!recordId.safeParse(eventId).success ||
		ids.length === 0 ||
		ids.length > MAX_BATCH ||
		!ids.every((id) => recordId.safeParse(id).success)
	)
		return { ok: false, message: "Choose up to 200 guests to check in." };

	const slow = await limited("guest.check_in", { user: user.id });
	if (slow) return { ok: false, message: slow.message };
	const door =
		typeof doorId === "string" && recordId.safeParse(doorId).success
			? doorId
			: null;
	const write = (withDoor: string | null) =>
		asUser(user, async (tx) => {
			// Only those who manage the event may date a check-in earlier; the
			// database makes anyone else's now, so it isn't sent or recorded.
			const dated =
				arrived &&
				(
					await tx.$queryRaw<{ ok: boolean }[]>`
						SELECT app.manages_event(${eventId}::uuid) AS ok`
				)[0]?.ok === true
					? arrived
					: null;
			// The day it counts for: the day they arrived.
			const day = await today(tx, eventId, dated ?? undefined);
			if (!day.ok) return day;
			await tx.checkIn.createMany({
				data: ids.map((registrationId) => ({
					registrationId,
					eventId,
					eventDayId: day.dayId,
					method: "manual",
					doorId: withDoor,
					...(dated ? { checkedInAt: dated } : {}),
				})),
				skipDuplicates: true,
			});
			// Dated earlier than now: who said so, and when, for the record.
			if (dated)
				await tx.auditLog.create({
					data: {
						eventId,
						action: "check_in.arrival_time",
						details: { guests: ids.length, arrivedAt: dated.toISOString() },
					},
				});
			return { ok: true } as const;
		});
	try {
		let result: Awaited<ReturnType<typeof write>>;
		try {
			result = await write(door);
		} catch (error) {
			// The remembered door was removed, or this volunteer is held to
			// another: send none, and the database records theirs or none.
			if (
				door &&
				error instanceof Error &&
				/door not open|not your door/.test(error.message)
			)
				result = await write(null);
			else throw error;
		}
		if (result.ok) {
			await forgetDoorCount(eventId);
			revalidatePath("/dashboard/[event]/guests", "page");
		}
		return result;
	} catch (error) {
		if (isDuplicate(error)) return { ok: true };
		// Their ticket's own days (the tickets migration).
		const said =
			error instanceof Error
				? `${String((error as { meta?: { driverAdapterError?: { cause?: { message?: unknown } } } }).meta?.driverAdapterError?.cause?.message ?? "")} ${error.message}`
				: "";
		if (/one entry used/.test(said))
			return {
				ok: false,
				message:
					"Their ticket lets them in once, and they were checked in on another day.",
			};
		if (/arrival time out of range/.test(said))
			return {
				ok: false,
				message: arrived
					? "Choose an arrival time on a day the event ran, not later than now."
					: "That arrival time can’t be used.",
			};
		if (/not this day/.test(said))
			return {
				ok: false,
				message: arrived
					? "Their ticket doesn’t admit them on that day."
					: "Their ticket doesn’t admit them today.",
			};
		if (/not your door/.test(said))
			return {
				ok: false,
				message:
					"You’re assigned to another door. Ask an organizer to move you.",
			};
		// A row-level security refusal: a cancelled guest, or not this event.
		// Anything else is a fault, and surfaces as one.
		if (error instanceof Error && /row-level security/.test(error.message))
			return {
				ok: false,
				message:
					"Some of these guests can’t be checked in: cancelled, or not on this event.",
			};
		throw error;
	}
}

/** Takes back today's check-in, and records who did. */
export async function undoCheckIn(
	eventId: string,
	registrationId: string,
): Promise<CheckInResult> {
	const user = await actingUser();
	if (
		!recordId.safeParse(eventId).success ||
		!recordId.safeParse(registrationId).success
	)
		return { ok: false, message: "That guest was not found." };

	const slow = await limited("guest.check_in", { user: user.id });
	if (slow) return { ok: false, message: slow.message };
	const result = await asUser(user, async (tx) => {
		const day = await today(tx, eventId);
		const dayId = day.ok ? day.dayId : null;
		const { count } = await tx.checkIn.deleteMany({
			where: { eventId, registrationId, eventDayId: dayId },
		});
		if (count === 0)
			return { ok: false, message: "They weren’t checked in today." } as const;
		await tx.auditLog.create({
			data: {
				eventId,
				action: "check_in.undo",
				targetId: registrationId,
				details: { day: dayId === null ? null : dayId.toString() },
			},
		});
		return { ok: true } as const;
	});
	if (result.ok) {
		await forgetDoorCount(eventId);
		revalidatePath("/dashboard/[event]/guests", "page");
	}
	return result;
}

/**
 * "Paid ₹415 online · code EARLY20", "Paid ₹830 online for 2 places", or
 * "Free with code FULL100": as MakeMyPass's guest view shows the amount
 * paid beside any code used.
 */
function onlinePaymentText(order: {
	totalMinor: bigint;
	quantity: number;
	couponCode: string | null;
}): string {
	if (order.totalMinor === 0n)
		return order.couponCode ? `Free with code ${order.couponCode}` : "Free";
	return [
		`Paid ${formatRupees(order.totalMinor)} online${order.quantity > 1 ? ` for ${order.quantity} places` : ""}`,
		order.couponCode ? `code ${order.couponCode}` : null,
	]
		.filter(Boolean)
		.join(" · ");
}
