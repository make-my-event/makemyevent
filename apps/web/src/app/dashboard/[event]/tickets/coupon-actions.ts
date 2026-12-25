"use server";

import {
	couponTicketProblem,
	readCoupon,
	recordId,
	zonedToUtc,
} from "@makemyevent/core";
import { Prisma } from "@makemyevent/db";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { asUser } from "@/lib/db";
import { publicPageChanged } from "@/lib/public-event";
import { limited } from "@/lib/rate-limit";
import { actingUser } from "@/lib/require-user";

/**
 * Discount codes on an event's paid tickets (20261231090000_coupons), made,
 * changed, switched off and deleted by those who manage the event, under
 * row-level security. What a code takes off, and whether a guest may use
 * it, is the database's to decide at checkout.
 */

export type CouponResult =
	| { ok: true; message?: string }
	| { ok: false; message: string; field?: string };

const NOT_ALLOWED =
	"You can't change this event's discount codes. Ask its owner or an admin for the Organizer role.";
/** Plenty for any event; a bound on one list. */
const COUPONS_MAX = 200;

const refused = (message = NOT_ALLOWED, field?: string): CouponResult => ({
	ok: false,
	message,
	...(field ? { field } : {}),
});

const input = z.object({
	code: z.string().max(60),
	kind: z.enum(["percent", "amount"]),
	value: z.string().max(20),
	allTickets: z.boolean(),
	ticketIds: z.array(recordId).max(100),
	maxUses: z.string().max(12),
	/** datetime-local on the event's clock; "" for none. */
	startsAt: z.string().max(20),
	endsAt: z.string().max(20),
	active: z.boolean(),
});

export type CouponForm = z.infer<typeof input>;

function refresh(eventId: string) {
	revalidatePath("/dashboard/[event]/tickets", "page");
	// The event page offers "Have a discount code?" only while one is on.
	publicPageChanged(eventId);
}

function at(local: string, timeZone: string | null): Date | null | "bad" {
	if (!local) return null;
	if (!timeZone) return "bad";
	const [date = "", time = ""] = local.split("T");
	return zonedToUtc(date, time.slice(0, 5), timeZone) ?? "bad";
}

function known(error: unknown): CouponResult | null {
	const text = error instanceof Error ? error.message : "";
	if (
		error instanceof Prisma.PrismaClientKnownRequestError &&
		error.code === "P2002"
	)
		return refused(
			"That code is already used at this event. Choose another.",
			"code",
		);
	if (/coupon: used/.test(text))
		return refused(
			"Guests have used this code, so its name stays. Turn it off and make a new one instead.",
			"code",
		);
	if (/row-level security|permission denied/.test(text)) return refused();
	return null;
}

/** Makes a code (couponId null) or changes one. */
export async function saveCoupon(
	eventId: string,
	couponId: string | null,
	raw: unknown,
): Promise<CouponResult> {
	const user = await actingUser();
	const parsed = input.safeParse(raw);
	if (
		!recordId.safeParse(eventId).success ||
		(couponId !== null && !recordId.safeParse(couponId).success) ||
		!parsed.success
	)
		return refused("That change could not be made.");
	const slow = await limited("event.write", { user: user.id });
	if (slow) return refused(slow.message);

	const event = await asUser(user, (tx) =>
		tx.event.findFirst({
			where: { id: eventId },
			select: {
				timeZone: true,
				ticketTypes: {
					where: { priceMinor: { gt: 0 } },
					select: { id: true, name: true, priceMinor: true },
				},
				_count: { select: { coupons: true } },
			},
		}),
	);
	if (!event) return refused();
	if (event.ticketTypes.length === 0)
		return refused("Codes work on paid tickets. Give a ticket a price first.");
	if (couponId === null && event._count.coupons >= COUPONS_MAX)
		return refused(`An event can have up to ${COUPONS_MAX} codes.`);

	const startsAt = at(parsed.data.startsAt, event.timeZone);
	const endsAt = at(parsed.data.endsAt, event.timeZone);
	if (startsAt === "bad" || endsAt === "bad")
		return refused(
			event.timeZone
				? "That date or time is not valid."
				: "Set the event's date and time zone first, on Event Page.",
			startsAt === "bad" ? "startsAt" : "endsAt",
		);
	const read = readCoupon({ ...parsed.data, startsAt, endsAt });
	if (!read.ok) return refused(read.message, read.field);
	const coupon = read.value;

	const paid = new Map(event.ticketTypes.map((t) => [t.id, t]));
	if (coupon.ticketIds.some((id) => !paid.has(id)))
		return refused(
			"A chosen ticket is free or was deleted. Reload and choose again.",
			"tickets",
		);
	const covered = coupon.allTickets
		? event.ticketTypes
		: coupon.ticketIds.map((id) => paid.get(id)).filter((t) => t !== undefined);
	const low = couponTicketProblem(coupon.kind, coupon.value, covered);
	if (low) return refused(low, "value");

	const data = {
		code: coupon.code,
		kind: coupon.kind,
		value: coupon.value,
		allTickets: coupon.allTickets,
		maxUses: coupon.maxUses,
		startsAt: coupon.startsAt,
		endsAt: coupon.endsAt,
		active: coupon.active,
	};
	try {
		const done = await asUser(user, async (tx) => {
			let id = couponId;
			if (id === null) {
				const made = await tx.coupon.create({
					data: { eventId, ...data },
					select: { id: true },
				});
				id = made.id;
			} else {
				const changed = await tx.coupon.updateMany({
					where: { id, eventId },
					data,
				});
				if (changed.count === 0) return false;
				await tx.couponTicket.deleteMany({ where: { couponId: id, eventId } });
			}
			if (!coupon.allTickets)
				await tx.couponTicket.createMany({
					data: coupon.ticketIds.map((ticketTypeId) => ({
						couponId: id,
						eventId,
						ticketTypeId,
					})),
				});
			await tx.auditLog.create({
				data: {
					eventId,
					action: couponId === null ? "coupon.create" : "coupon.change",
					targetId: id,
					details: {
						code: coupon.code,
						kind: coupon.kind,
						value: coupon.value.toString(),
						allTickets: coupon.allTickets,
						tickets: coupon.ticketIds,
						maxUses: coupon.maxUses,
						active: coupon.active,
					},
				},
			});
			return true;
		});
		if (!done) return refused();
	} catch (error) {
		const result = known(error);
		if (result) return result;
		throw error;
	}
	refresh(eventId);
	return { ok: true, message: couponId === null ? "Code made." : "Saved." };
}

/** Turns a code on or off: off, guests can't use it, from now. */
export async function setCouponActive(
	eventId: string,
	couponId: string,
	active: boolean,
): Promise<CouponResult> {
	const user = await actingUser();
	if (
		!recordId.safeParse(eventId).success ||
		!recordId.safeParse(couponId).success ||
		typeof active !== "boolean"
	)
		return refused("That change could not be made.");
	const slow = await limited("event.write", { user: user.id });
	if (slow) return refused(slow.message);
	try {
		const done = await asUser(user, async (tx) => {
			const changed = await tx.coupon.updateMany({
				where: { id: couponId, eventId },
				data: { active },
			});
			if (changed.count === 0) return false;
			await tx.auditLog.create({
				data: {
					eventId,
					action: active ? "coupon.on" : "coupon.off",
					targetId: couponId,
				},
			});
			return true;
		});
		if (!done) return refused();
	} catch (error) {
		const result = known(error);
		if (result) return result;
		throw error;
	}
	refresh(eventId);
	return { ok: true, message: active ? "Code on." : "Code off." };
}

/** Deletes a code no order has used; a used one is turned off instead. */
export async function deleteCoupon(
	eventId: string,
	couponId: string,
): Promise<CouponResult> {
	const user = await actingUser();
	if (
		!recordId.safeParse(eventId).success ||
		!recordId.safeParse(couponId).success
	)
		return refused("That change could not be made.");
	const slow = await limited("event.write", { user: user.id });
	if (slow) return refused(slow.message);
	try {
		const done = await asUser(user, async (tx) => {
			const used = await tx.order.count({ where: { couponId, eventId } });
			if (used > 0) return "used" as const;
			const gone = await tx.coupon.deleteMany({
				where: { id: couponId, eventId },
			});
			if (gone.count === 0) return false;
			await tx.auditLog.create({
				data: { eventId, action: "coupon.delete", targetId: couponId },
			});
			return true;
		});
		if (done === "used")
			return refused(
				"Guests have used this code, so it stays on their orders. Turn it off instead.",
			);
		if (!done) return refused();
	} catch (error) {
		if (
			error instanceof Prisma.PrismaClientKnownRequestError &&
			error.code === "P2003"
		)
			return refused(
				"Guests have used this code, so it stays on their orders. Turn it off instead.",
			);
		const result = known(error);
		if (result) return result;
		throw error;
	}
	refresh(eventId);
	return { ok: true, message: "Code deleted." };
}
