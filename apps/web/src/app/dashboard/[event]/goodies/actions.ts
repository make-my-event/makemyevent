"use server";

import {
	GOODIES_MAX,
	type GoodieForm,
	goodieInput,
	readGoodie,
	recordId,
} from "@makemyevent/core";
import { Prisma } from "@makemyevent/db";
import { revalidatePath } from "next/cache";
import { asUser } from "@/lib/db";
import { limited } from "@/lib/rate-limit";
import { actingUser } from "@/lib/require-user";

/**
 * Goodies (20270107090000_goodies): items made, changed, retired and
 * deleted by those who manage the event, under row-level security. Who
 * gets one is the database's to decide when staff scan
 * (app.hand_out_goodie, from Scan QR).
 */

export type GoodieResult =
	| { ok: true; message?: string }
	| { ok: false; message: string; field?: keyof GoodieForm };

const NOT_ALLOWED =
	"You can't change this event's goodies. Ask its owner or an admin for the Organizer role.";

const refused = (
	message = NOT_ALLOWED,
	field?: keyof GoodieForm,
): GoodieResult => ({ ok: false, message, ...(field ? { field } : {}) });

function refresh() {
	revalidatePath("/dashboard/[event]/goodies", "page");
	revalidatePath("/dashboard/[event]/scan-qr", "page");
}

function denied(error: unknown): boolean {
	const text = error instanceof Error ? error.message : "";
	return /row-level security|permission denied|not allowed/.test(text);
}

/** Makes an item (goodieId null) or changes one. */
export async function saveGoodie(
	eventId: string,
	goodieId: string | null,
	raw: unknown,
): Promise<GoodieResult> {
	const user = await actingUser();
	const parsed = goodieInput.safeParse(raw);
	if (
		!recordId.safeParse(eventId).success ||
		(goodieId !== null && !recordId.safeParse(goodieId).success) ||
		!parsed.success
	)
		return refused("That change could not be made.");
	const read = readGoodie(parsed.data);
	if (!read.ok) return refused(read.message, read.field);
	const goodie = read.value;
	const slow = await limited("event.write", { user: user.id });
	if (slow) return refused(slow.message);

	try {
		const done = await asUser(user, async (tx) => {
			const event = await tx.event.findFirst({
				where: { id: eventId },
				select: {
					_count: { select: { goodies: true, days: true } },
					ticketTypes: { select: { id: true } },
				},
			});
			if (!event) return "gone" as const;
			const ids = new Set(event.ticketTypes.map((t) => t.id));
			if (goodie.ticketIds.some((t) => !ids.has(t))) return "tickets" as const;
			if (goodieId === null && event._count.goodies >= GOODIES_MAX)
				return "many" as const;
			// Once each day only means something on an event of several days.
			const data = {
				name: goodie.name,
				eachCount: goodie.eachCount,
				stock: goodie.stock,
				eachDay: goodie.eachDay && event._count.days > 1,
				allTickets: goodie.allTickets,
			};
			let id = goodieId;
			if (id === null) {
				const made = await tx.eventGoodie.create({
					data: { eventId, ...data, position: event._count.goodies },
					select: { id: true },
				});
				id = made.id;
			} else {
				const changed = await tx.eventGoodie.updateMany({
					where: { id, eventId },
					data,
				});
				if (changed.count === 0) return "gone" as const;
				await tx.eventGoodieTicket.deleteMany({
					where: { goodieId: id, eventId },
				});
			}
			if (!goodie.allTickets)
				await tx.eventGoodieTicket.createMany({
					data: goodie.ticketIds.map((ticketTypeId) => ({
						goodieId: id,
						eventId,
						ticketTypeId,
					})),
				});
			return "ok" as const;
		});
		if (done === "tickets")
			return refused(
				"A chosen ticket was deleted. Reload and choose again.",
				"ticketIds",
			);
		if (done === "many")
			return refused(`An event can have up to ${GOODIES_MAX} goodies.`);
		if (done === "gone") return refused();
	} catch (error) {
		if (denied(error)) return refused();
		throw error;
	}
	refresh();
	return { ok: true, message: goodieId === null ? "Added." : "Saved." };
}

/** Retired: off the scanner, its hand-outs kept. Back: on it again. */
export async function setGoodieRetired(
	eventId: string,
	goodieId: string,
	retired: boolean,
): Promise<GoodieResult> {
	const user = await actingUser();
	if (
		!recordId.safeParse(eventId).success ||
		!recordId.safeParse(goodieId).success ||
		typeof retired !== "boolean"
	)
		return refused("That change could not be made.");
	const slow = await limited("event.write", { user: user.id });
	if (slow) return refused(slow.message);
	try {
		const changed = await asUser(user, (tx) =>
			tx.eventGoodie.updateMany({
				where: { id: goodieId, eventId },
				data: { retiredAt: retired ? new Date() : null },
			}),
		);
		if (changed.count === 0) return refused();
	} catch (error) {
		if (denied(error)) return refused();
		throw error;
	}
	refresh();
	return {
		ok: true,
		message: retired ? "Taken off the scanner." : "Back on the scanner.",
	};
}

/** Deletes an item never handed out; one that was is retired instead. */
export async function deleteGoodie(
	eventId: string,
	goodieId: string,
): Promise<GoodieResult> {
	const user = await actingUser();
	if (
		!recordId.safeParse(eventId).success ||
		!recordId.safeParse(goodieId).success
	)
		return refused("That change could not be made.");
	const slow = await limited("event.write", { user: user.id });
	if (slow) return refused(slow.message);
	const USED =
		"It has been handed out, so it stays with those records. Take it off the scanner instead.";
	try {
		const gone = await asUser(user, async (tx) => {
			if (await tx.goodieHandout.count({ where: { goodieId, eventId } }))
				return "used" as const;
			const { count } = await tx.eventGoodie.deleteMany({
				where: { id: goodieId, eventId },
			});
			return count > 0 ? ("ok" as const) : ("gone" as const);
		});
		if (gone === "used") return refused(USED);
		if (gone === "gone") return refused();
	} catch (error) {
		if (
			error instanceof Prisma.PrismaClientKnownRequestError &&
			error.code === "P2003"
		)
			return refused(USED);
		if (denied(error)) return refused();
		throw error;
	}
	refresh();
	return { ok: true, message: "Deleted." };
}

/** One person's hand-out, as "Who got it" lists it. */
export type HandoutRow = {
	id: string;
	name: string;
	ticket: string;
	units: number;
	/** ISO times. */
	at: string;
	by: string | null;
	door: string | null;
	/** The event day, for an each-day item: "2026-12-27". */
	day: string | null;
	undoneAt: string | null;
};

/** The most one list shows; the CSV has everyone. */
const HANDOUTS_SHOWN = 300;

/** Who got an item, newest first, taken-back ones included. A read. */
export async function goodieHandouts(
	eventId: string,
	goodieId: string,
): Promise<{ ok: true; rows: HandoutRow[]; more: boolean } | { ok: false }> {
	const user = await actingUser();
	if (
		!recordId.safeParse(eventId).success ||
		!recordId.safeParse(goodieId).success
	)
		return { ok: false };
	const rows = await asUser(user, (tx) =>
		tx.goodieHandout.findMany({
			where: { goodieId, eventId },
			orderBy: [{ givenAt: "desc" }, { id: "desc" }],
			take: HANDOUTS_SHOWN + 1,
			select: {
				id: true,
				units: true,
				givenAt: true,
				undoneAt: true,
				registration: {
					select: {
						attendeeName: true,
						ticketType: { select: { name: true } },
					},
				},
				by: { select: { displayName: true } },
				door: { select: { name: true } },
				eventDay: { select: { day: true } },
			},
		}),
	);
	return {
		ok: true,
		more: rows.length > HANDOUTS_SHOWN,
		rows: rows.slice(0, HANDOUTS_SHOWN).map((r) => ({
			id: r.id.toString(),
			name: r.registration.attendeeName,
			ticket: r.registration.ticketType.name,
			units: r.units,
			at: r.givenAt.toISOString(),
			by: r.by?.displayName ?? null,
			door: r.door?.name ?? null,
			day: r.eventDay ? r.eventDay.day.toISOString().slice(0, 10) : null,
			undoneAt: r.undoneAt?.toISOString() ?? null,
		})),
	};
}

/**
 * Takes a hand-out back: its units are free again and the guest can get
 * the item once more. Organizers any time; the person who gave it, within
 * two minutes (the database decides).
 */
export async function undoHandout(
	eventId: string,
	handoutId: string,
): Promise<GoodieResult> {
	const user = await actingUser();
	if (!recordId.safeParse(eventId).success || !/^\d{1,18}$/.test(handoutId))
		return refused("That change could not be made.");
	const slow = await limited("guest.check_in", { user: user.id });
	if (slow) return refused(slow.message);
	try {
		const [row] = await asUser(
			user,
			(tx) =>
				tx.$queryRaw<{ undone: boolean }[]>`
				SELECT app.undo_goodie_handout(h.id) AS undone
				  FROM goodie_handouts h
				 WHERE h.id = ${BigInt(handoutId)} AND h.event_id = ${eventId}::uuid`,
		);
		if (!row) return refused();
		if (!row.undone) return { ok: true, message: "Already taken back." };
	} catch (error) {
		if (denied(error))
			return refused(
				"Only an organizer can take this back now. It was given over two minutes ago.",
			);
		throw error;
	}
	refresh();
	return { ok: true, message: "Taken back." };
}
