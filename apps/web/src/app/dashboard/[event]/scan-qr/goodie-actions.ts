"use server";

import { type GiveOutcome, readTicketCode, recordId } from "@makemyevent/core";
import { revalidatePath } from "next/cache";
import { asUser } from "@/lib/db";
import { masterKey, readPass } from "@/lib/pass-token";
import { limited } from "@/lib/rate-limit";
import { actingUser } from "@/lib/require-user";

/**
 * Handing out a goodie at the door (20270107090000_goodies): the guest is
 * found as a check-in finds them (a scanned pass, a typed code, a pick from
 * the list), then app.hand_out_goodie decides, under the item's row lock:
 * checked in, their ticket, once (or once a day), and stock. Anyone on the
 * team, as at the door.
 */

export type GiveResult =
	| {
			ok: true;
			outcome: GiveOutcome;
			item: { name: string; units: number };
			guest?: { id: string; name: string; ticket: string; code: string };
			/** Given: the hand-out, for Undo, and units left (null: no limit). */
			handout?: string;
			left?: number | null;
			/** Already: when, by whom, at which door. */
			earlier?: { at: string; by: string | null; door: string | null };
	  }
	| { ok: false; message: string };

/** How staff found the guest. */
export type GiveTo = { pass: string } | { code: string } | { guest: string };

const NO_KEY =
	"Passes aren't set up on this site yet. It needs TICKET_SIGNING_KEY.";

type Given = {
	outcome: GiveOutcome;
	handout?: number;
	units?: number;
	left?: number | null;
	at?: string;
	by?: string | null;
	door?: string | null;
};

export async function giveGoodie(
	eventId: string,
	goodieId: string,
	to: GiveTo,
	doorId?: string | null,
): Promise<GiveResult> {
	const user = await actingUser();
	if (
		!recordId.safeParse(eventId).success ||
		!recordId.safeParse(goodieId).success ||
		typeof to !== "object" ||
		to === null
	)
		return { ok: false, message: "That couldn't be handed out." };
	const slow = await limited("guest.check_in", { user: user.id });
	if (slow) return { ok: false, message: slow.message };
	const door =
		typeof doorId === "string" && recordId.safeParse(doorId).success
			? doorId
			: null;

	// Who it is: a pass is checked here (signature, event, key version), a
	// code read the way the database writes it.
	let claims: ReturnType<typeof readPass> = null;
	let code: string | null = null;
	let guestId: string | null = null;
	if ("pass" in to) {
		const master = masterKey();
		if (!master) return { ok: false, message: NO_KEY };
		claims =
			typeof to.pass === "string" && to.pass.length <= 200
				? readPass(master, to.pass.trim())
				: null;
	} else if ("code" in to) {
		code = typeof to.code === "string" ? readTicketCode(to.code) : null;
		if (!code)
			return {
				ok: false,
				message: "That isn't a ticket code. It looks like MME-7K2Q-9F4B.",
			};
	} else if ("guest" in to && recordId.safeParse(to.guest).success)
		guestId = to.guest;
	else return { ok: false, message: "That guest wasn't found. Search again." };

	try {
		const result = await asUser(user, async (tx): Promise<GiveResult> => {
			const item = await tx.eventGoodie.findFirst({
				where: { id: goodieId, eventId },
				select: { name: true, eachCount: true },
			});
			if (!item)
				return {
					ok: false,
					message: "That item was deleted. Pick another.",
				};
			const said = { name: item.name, units: item.eachCount };
			const plain = (outcome: GiveOutcome): GiveResult => ({
				ok: true,
				outcome,
				item: said,
			});

			if ("pass" in to) {
				if (!claims) return plain("unknown");
				if (claims.eventId !== eventId) return plain("other_event");
				const event = await tx.event.findUnique({
					where: { id: eventId },
					select: { ticketKeyVersion: true },
				});
				if (event?.ticketKeyVersion !== claims.version)
					return plain("reissued");
			}
			const guest = await tx.registration.findFirst({
				where: claims
					? { id: claims.registrationId, eventId }
					: code
						? { ticketCode: code, eventId }
						: { id: guestId as string, eventId },
				select: {
					id: true,
					attendeeName: true,
					ticketCode: true,
					ticketType: { select: { name: true } },
				},
			});
			if (!guest) return plain("unknown");
			const shown = {
				id: guest.id,
				name: guest.attendeeName,
				ticket: guest.ticketType.name,
				code: guest.ticketCode,
			};

			const [row] = await tx.$queryRaw<{ r: Given }[]>`
				SELECT app.hand_out_goodie(${goodieId}::uuid, ${guest.id}::uuid,
				                           ${door}::uuid) AS r`;
			const r = row?.r;
			if (!r) return plain("unknown");
			if (r.outcome === "given")
				return {
					ok: true,
					outcome: "given",
					item: { name: item.name, units: r.units ?? item.eachCount },
					guest: shown,
					handout: String(r.handout),
					left: r.left ?? null,
				};
			if (r.outcome === "already")
				return {
					ok: true,
					outcome: "already",
					item: said,
					guest: shown,
					earlier: {
						at: new Date(r.at ?? Date.now()).toISOString(),
						by: r.by ?? null,
						door: r.door ?? null,
					},
				};
			return { ok: true, outcome: r.outcome, item: said, guest: shown };
		});
		if (result.ok && result.outcome === "given")
			revalidatePath("/dashboard/[event]/goodies", "page");
		return result;
	} catch (error) {
		const text = error instanceof Error ? error.message : "";
		if (/not allowed|row-level security|permission denied/.test(text))
			return {
				ok: false,
				message: "You can't hand out goodies at this event.",
			};
		throw error;
	}
}

/** Most items one check-in also hands out: a bound on one call. */
const ALSO_MAX = 10;

/**
 * "Also hand out" at check-in: right after a guest is let in, each item
 * this phone ticked, in one transaction, each decided by the database as a
 * hand-out alone would be. One result per item, in the order asked.
 */
export async function giveAlso(
	eventId: string,
	goodieIds: string[],
	guestId: string,
	doorId?: string | null,
): Promise<GiveResult[]> {
	const user = await actingUser();
	if (
		!recordId.safeParse(eventId).success ||
		!recordId.safeParse(guestId).success ||
		!Array.isArray(goodieIds) ||
		goodieIds.length === 0 ||
		goodieIds.length > ALSO_MAX ||
		!goodieIds.every((id) => recordId.safeParse(id).success)
	)
		return [];
	const slow = await limited("guest.check_in", { user: user.id });
	if (slow) return [{ ok: false, message: slow.message }];
	const door =
		typeof doorId === "string" && recordId.safeParse(doorId).success
			? doorId
			: null;
	try {
		const results = await asUser(user, async (tx) => {
			const items = await tx.eventGoodie.findMany({
				where: { id: { in: [...new Set(goodieIds)] }, eventId },
				select: { id: true, name: true, eachCount: true },
			});
			const out: GiveResult[] = [];
			for (const id of new Set(goodieIds)) {
				const item = items.find((i) => i.id === id);
				if (!item) continue;
				const [row] = await tx.$queryRaw<{ r: Given }[]>`
					SELECT app.hand_out_goodie(${id}::uuid, ${guestId}::uuid,
					                           ${door}::uuid) AS r`;
				const r = row?.r;
				const said = { name: item.name, units: r?.units ?? item.eachCount };
				if (!r) continue;
				out.push(
					r.outcome === "given"
						? {
								ok: true,
								outcome: "given",
								item: said,
								handout: String(r.handout),
								left: r.left ?? null,
							}
						: r.outcome === "already"
							? {
									ok: true,
									outcome: "already",
									item: said,
									earlier: {
										at: new Date(r.at ?? Date.now()).toISOString(),
										by: r.by ?? null,
										door: r.door ?? null,
									},
								}
							: { ok: true, outcome: r.outcome, item: said },
				);
			}
			return out;
		});
		if (results.some((r) => r.ok && r.outcome === "given"))
			revalidatePath("/dashboard/[event]/goodies", "page");
		return results;
	} catch (error) {
		const text = error instanceof Error ? error.message : "";
		if (/not allowed|row-level security|permission denied/.test(text))
			return [
				{ ok: false, message: "You can't hand out goodies at this event." },
			];
		throw error;
	}
}
