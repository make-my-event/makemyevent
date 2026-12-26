"use server";

import {
	type Answer,
	answerText,
	doorAnswer,
	type FieldSettings,
	groupName,
	isFieldKind,
	readTicketCode,
	recordId,
	type ScanOutcome,
} from "@makemyevent/core";
import { Prisma, type Tx } from "@makemyevent/db";
import { revalidatePath } from "next/cache";
import { asUser } from "@/lib/db";
import { masterKey, readPass } from "@/lib/pass-token";
import { limited } from "@/lib/rate-limit";
import { actingUser } from "@/lib/require-user";
import { getCurrentUser } from "@/lib/supabase/identity";
import { checkInDay } from "../check-in-day";
import { type DoorCount, doorCountFor, forgetDoorCount } from "./door-count";

/**
 * The door: a scanned pass, a typed ticket code, or a guest picked from the
 * list, checked by the server and let in under row-level security, as the
 * person scanning (anyone on the team). The pass's signature, its event
 * and its key version are checked here; the guest's state and their
 * ticket's days by the database. One check-in per guest per day, so two
 * doors scanning one person at once get one "Admitted" and one "Already
 * in". With doors on, each check-in records the door: the scanner's, or
 * an assigned volunteer's own (the database fills and holds it).
 *
 * Door staff see a guest's name, ticket and ticket code, and the answers
 * the organizers picked as door checks: never their email or phone, since
 * the screen is seen by the queue. With "Ask before letting in" on, a first
 * check-in waits ("check_first") until staff let the guest in.
 */

export type ScanResult =
	| {
			ok: true;
			outcome: ScanOutcome;
			/** For admitted and already in. */
			guest?: {
				id: string;
				name: string;
				ticket: string;
				code: string;
				/** Group Guests on: the group they're in, to tell them. */
				group: string | null;
				/** Door checks: the picked answers, in order. */
				checks?: { label: string; answer: string }[];
			};
			/** For admitted: when, by the database's clock. */
			at?: string;
			/** For admitted: the door it recorded, if the event has doors. */
			door?: string | null;
			/** For already in: when, by whom, at which door. */
			earlier?: { at: string; by: string | null; door: string | null };
	  }
	| { ok: false; message: string };

export type { DoorCount } from "./door-count";

/** One guest in the door's list. */
export type DoorGuest = {
	id: string;
	name: string;
	ticket: string;
	code: string;
	/** Checked in today: when, by whom, at which door. Null: not yet. */
	in: { at: string; by: string | null; door: string | null } | null;
};

export type DoorFilter = "all" | "in" | "out";

const NO_KEY =
	"Passes aren't set up on this site yet. It needs TICKET_SIGNING_KEY.";
const PAGE = 30;
/** The most one read returns: ten pages, re-read together. */
const TAKE_MAX = 300;

/** The door this phone is at, as it sent it: an id, or none. */
function doorOf(value: unknown): string | null {
	return typeof value === "string" && recordId.safeParse(value).success
		? value
		: null;
}

type Found = {
	id: string;
	attendeeName: string;
	status: string;
	ticketCode: string;
	ticketType: { name: string };
	group: { position: number; name: string | null } | null;
	event: { groupsEnabled: boolean; doorConfirm: boolean };
};

const FOUND = {
	id: true,
	attendeeName: true,
	status: true,
	ticketCode: true,
	ticketType: { select: { name: true } },
	group: { select: { position: true, name: true } },
	event: { select: { groupsEnabled: true, doorConfirm: true } },
} as const;

const who = (guest: Found) => ({
	id: guest.id,
	name: guest.attendeeName,
	ticket: guest.ticketType.name,
	code: guest.ticketCode,
	group:
		guest.event.groupsEnabled && guest.group ? groupName(guest.group) : null,
});

/**
 * Their group just after checking in: placing at check-in happens in the
 * same transaction, by the database (app.place_in_group).
 */
async function groupNow(tx: Tx, guest: Found): Promise<string | null> {
	if (!guest.event.groupsEnabled) return null;
	const row = await tx.registration.findUnique({
		where: { id: guest.id },
		select: { group: { select: { position: true, name: true } } },
	});
	return row?.group ? groupName(row.group) : null;
}

async function earlierCheckIn(
	tx: Tx,
	registrationId: string,
	dayId: bigint | null,
) {
	const row = await tx.checkIn.findFirst({
		where: { registrationId, eventDayId: dayId },
		select: {
			checkedInAt: true,
			door: { select: { name: true } },
			by: { select: { displayName: true } },
		},
	});
	return row
		? {
				at: row.checkedInAt.toISOString(),
				by: row.by?.displayName ?? null,
				door: row.door?.name ?? null,
			}
		: null;
}

/**
 * The answers the organizers picked to show at the door, in their order:
 * two small reads by index, none of them email or phone (the database
 * refuses those kinds as door checks).
 */
async function checksOf(
	tx: Tx,
	eventId: string,
	registrationId: string,
): Promise<{ label: string; answer: string }[]> {
	const fields = await tx.formField.findMany({
		where: { eventId, doorCheck: { not: null } },
		orderBy: { doorCheck: "asc" },
		select: { id: true, kind: true, label: true, settings: true },
	});
	if (fields.length === 0) return [];
	const answers = await tx.registrationAnswer.findMany({
		where: { registrationId, fieldId: { in: fields.map((f) => f.id) } },
		select: { fieldId: true, value: true, otherText: true },
	});
	return fields.map((f) => {
		const a = answers.find((x) => x.fieldId === f.id);
		const text =
			a && isFieldKind(f.kind)
				? answerText(
						{ kind: f.kind, settings: f.settings as FieldSettings },
						a.value as Answer,
						a.otherText,
					)
				: "";
		return { label: f.label, answer: doorAnswer(text) };
	});
}

/** In: let in (or back in). Out: scanned out as they leave. */
export type Direction = "in" | "out";

function directionOf(value: unknown): Direction {
	return value === "out" ? "out" : "in";
}

const CHECKOUT_OFF =
	"Check-out scan is off for this event. Turn it on in Event Page.";

/**
 * Lets one found guest in, or says why not. With check-out scan on, a guest
 * who was scanned out comes back in (their first check-in stands), and the
 * Out direction scans them out.
 */
async function admit(
	user: Awaited<ReturnType<typeof actingUser>>,
	eventId: string,
	doorId: string | null,
	method: "scan" | "manual",
	find: (tx: Tx) => Promise<Found | null>,
	direction: Direction = "in",
	/** Staff tapped Let in after a held scan: don't hold again. */
	letIn = false,
): Promise<ScanResult> {
	let result: ScanResult;
	try {
		result = await asUser(user, async (tx): Promise<ScanResult> => {
			const guest = await find(tx);
			if (!guest) return { ok: true, outcome: "unknown" };
			if (guest.status === "cancelled")
				return { ok: true, outcome: "cancelled", guest: who(guest) };
			if (guest.status !== "confirmed")
				return { ok: true, outcome: "waitlisted", guest: who(guest) };
			const day = await checkInDay(tx, eventId);
			if (!day.ok) return { ok: true, outcome: "not_running" };
			if (direction === "out" && !day.checkout)
				return { ok: false, message: CHECKOUT_OFF };
			const row = await tx.checkIn.findFirst({
				where: { registrationId: guest.id, eventDayId: day.dayId },
				select: { id: true, outAt: true },
			});

			if (direction === "out") {
				if (!row) return { ok: true, outcome: "not_in", guest: who(guest) };
				// Out only if still in: two doors scanning at once get one
				// "Checked out" and one "Already out".
				const { count } = await tx.checkIn.updateMany({
					where: { id: row.id, outAt: null },
					data: { outAt: new Date() },
				});
				if (count === 0)
					return {
						ok: true,
						outcome: "already_out",
						guest: who(guest),
						...((await earlierCheckOut(tx, row.id)) ?? {}),
					};
				return {
					ok: true,
					outcome: "checked_out",
					guest: who(guest),
					at: new Date().toISOString(),
				};
			}

			if (row) {
				if (day.checkout && row.outAt) {
					const { count } = await tx.checkIn.updateMany({
						where: { id: row.id, outAt: { not: null } },
						data: { outAt: null },
					});
					if (count > 0)
						return {
							ok: true,
							outcome: "back_in",
							guest: {
								...who(guest),
								group: await groupNow(tx, guest),
								checks: await checksOf(tx, eventId, guest.id),
							},
							at: new Date().toISOString(),
						};
				}
				const earlier = await earlierCheckIn(tx, guest.id, day.dayId);
				return {
					ok: true,
					outcome: "already_in",
					guest: {
						...who(guest),
						checks: await checksOf(tx, eventId, guest.id),
					},
					...(earlier ? { earlier } : {}),
				};
			}
			// Ask before letting in: nothing is written until staff say so.
			if (guest.event.doorConfirm && !letIn)
				return {
					ok: true,
					outcome: "check_first",
					guest: {
						...who(guest),
						checks: await checksOf(tx, eventId, guest.id),
					},
				};
			const made = await tx.checkIn.create({
				data: {
					registrationId: guest.id,
					eventId,
					eventDayId: day.dayId,
					method,
					doorId,
				},
				select: { checkedInAt: true, door: { select: { name: true } } },
			});
			return {
				ok: true,
				outcome: "admitted",
				guest: {
					...who(guest),
					group: await groupNow(tx, guest),
					checks: await checksOf(tx, eventId, guest.id),
				},
				at: made.checkedInAt.toISOString(),
				door: made.door?.name ?? null,
			};
		});
	} catch (error) {
		const said =
			error instanceof Error
				? `${String((error as { meta?: { driverAdapterError?: { cause?: { message?: unknown } } } }).meta?.driverAdapterError?.cause?.message ?? "")} ${error.message}`
				: "";
		// Their ticket's own days (the tickets migration).
		if (/one entry used/.test(said))
			return { ok: true, outcome: "used_elsewhere" };
		if (/not this day/.test(said)) return { ok: true, outcome: "not_today" };
		// Doors (the event_doors migration).
		if (/not your door/.test(said))
			return {
				ok: false,
				message:
					"You're assigned to another door. Ask an organizer to move you.",
			};
		if (/door not open/.test(said))
			return {
				ok: false,
				message: "That door was removed. Pick your door again.",
			};
		// Turned off on another screen a moment ago.
		if (/check-out off/.test(said)) return { ok: false, message: CHECKOUT_OFF };
		// Another door let them in a moment ago: say who, from a fresh read.
		if (
			error instanceof Prisma.PrismaClientKnownRequestError &&
			error.code === "P2002"
		)
			return asUser(user, async (tx): Promise<ScanResult> => {
				const guest = await find(tx);
				const day = await checkInDay(tx, eventId);
				if (!guest || !day.ok) return { ok: true, outcome: "unknown" };
				const earlier = await earlierCheckIn(tx, guest.id, day.dayId);
				return {
					ok: true,
					outcome: "already_in",
					guest: who(guest),
					...(earlier ? { earlier } : {}),
				};
			});
		if (/row-level security|permission denied/.test(said))
			return { ok: false, message: "You can't let guests in at this event." };
		throw error;
	}
	if (
		result.ok &&
		(result.outcome === "admitted" ||
			result.outcome === "back_in" ||
			result.outcome === "checked_out")
	) {
		await forgetDoorCount(eventId);
		revalidatePath("/dashboard/[event]/guests", "page");
	}
	return result;
}

/** When and by whom a guest was scanned out, for "Already out". */
async function earlierCheckOut(tx: Tx, checkInId: bigint) {
	const row = await tx.checkIn.findUnique({
		where: { id: checkInId },
		select: { outAt: true, outByUser: { select: { displayName: true } } },
	});
	return row?.outAt
		? {
				earlier: {
					at: row.outAt.toISOString(),
					by: row.outByUser?.displayName ?? null,
					door: null,
				},
			}
		: null;
}

async function ready(eventId: string) {
	const user = await actingUser();
	if (!recordId.safeParse(eventId).success)
		return { ok: false as const, message: "That event was not found." };
	const slow = await limited("guest.check_in", { user: user.id });
	if (slow) return { ok: false as const, message: slow.message };
	return { ok: true as const, user };
}

/** A pass the camera read. */
export async function scanPass(
	eventId: string,
	scanned: string,
	doorId?: string | null,
	direction?: Direction,
): Promise<ScanResult> {
	const start = await ready(eventId);
	if (!start.ok) return start;
	const master = masterKey();
	if (!master) return { ok: false, message: NO_KEY };
	const claims =
		typeof scanned === "string" && scanned.length <= 200
			? readPass(master, scanned.trim())
			: null;
	if (!claims) return { ok: true, outcome: "unknown" };
	if (claims.eventId !== eventId) return { ok: true, outcome: "other_event" };
	const version = await asUser(start.user, (tx) =>
		tx.event.findUnique({
			where: { id: eventId },
			select: { ticketKeyVersion: true },
		}),
	);
	if (!version) return { ok: false, message: "That event was not found." };
	if (version.ticketKeyVersion !== claims.version)
		return { ok: true, outcome: "reissued" };
	return admit(
		start.user,
		eventId,
		doorOf(doorId),
		"scan",
		(tx) =>
			tx.registration.findFirst({
				where: { id: claims.registrationId, eventId },
				select: FOUND,
			}),
		directionOf(direction),
	);
}

/** A ticket code typed in, for a pass that won't scan. */
export async function scanCode(
	eventId: string,
	typed: string,
	doorId?: string | null,
	direction?: Direction,
): Promise<ScanResult> {
	const start = await ready(eventId);
	if (!start.ok) return start;
	const code = typeof typed === "string" ? readTicketCode(typed) : null;
	if (!code)
		return {
			ok: false,
			message: "That isn't a ticket code. It looks like MME-7K2Q-9F4B.",
		};
	return admit(
		start.user,
		eventId,
		doorOf(doorId),
		"manual",
		(tx) =>
			tx.registration.findFirst({
				where: { ticketCode: code, eventId },
				select: FOUND,
			}),
		directionOf(direction),
	);
}

/**
 * A guest picked from the list or the name lookup, or just added; or let in
 * after a held scan (letIn, with how they were found: scanned or typed).
 */
export async function checkInGuest(
	eventId: string,
	registrationId: string,
	doorId?: string | null,
	direction?: Direction,
	confirmed?: { letIn: boolean; method: "scan" | "manual" },
): Promise<ScanResult> {
	const start = await ready(eventId);
	if (!start.ok) return start;
	if (!recordId.safeParse(registrationId).success)
		return { ok: true, outcome: "unknown" };
	return admit(
		start.user,
		eventId,
		doorOf(doorId),
		confirmed?.method === "scan" ? "scan" : "manual",
		(tx) =>
			tx.registration.findFirst({
				where: { id: registrationId, eventId },
				select: FOUND,
			}),
		directionOf(direction),
		confirmed?.letIn === true,
	);
}

/**
 * Today's door: how many are in, of how many with a place. Asked by every
 * open scanner every few seconds, so it's worked out once per few seconds
 * per event (door-count.ts), after this person's own read of the event
 * shows they may see it.
 */
export async function doorCount(eventId: string): Promise<DoorCount | null> {
	// Asked every few seconds in the background: signed out, it answers
	// nothing rather than sending the scanner to sign in. A scan does that.
	const user = await getCurrentUser();
	if (!user || !recordId.safeParse(eventId).success) return null;
	return asUser(user, async (tx) => {
		// Reads the event under row-level security: not on its team, not found.
		const day = await checkInDay(tx, eventId);
		if (day.ok) return doorCountFor(tx, eventId, day.dayId, day.checkout);
		const found = await tx.event.count({ where: { id: eventId } });
		if (!found) return null;
		// Not a day the event runs: no one is in today.
		const tickets = await tx.ticketType.findMany({
			where: { eventId },
			select: { registeredCount: true },
		});
		return {
			in: 0,
			of: tickets.reduce((sum, t) => sum + Number(t.registeredCount), 0),
			inside: null,
		};
	});
}

/** Where the next page starts: opaque to the phone, checked on return. */
type After =
	| { by: "name"; name: string; id: string }
	| { by: "in"; checkIn: bigint };

function afterOf(value: unknown, filter: DoorFilter): After | null {
	if (typeof value !== "string" || value.length > 400) return null;
	if (filter === "in")
		return /^\d{1,19}$/.test(value)
			? { by: "in", checkIn: BigInt(value) }
			: null;
	try {
		const read: unknown = JSON.parse(value);
		if (
			typeof read === "object" &&
			read !== null &&
			typeof (read as { n?: unknown }).n === "string" &&
			(read as { n: string }).n.length <= 300 &&
			recordId.safeParse((read as { i?: unknown }).i).success
		)
			return {
				by: "name",
				name: (read as { n: string }).n,
				id: (read as { i: string }).i,
			};
	} catch {
		// Not one of ours: from the start.
	}
	return null;
}

/**
 * The door's guest list: everyone with a place, or those in today (latest
 * first), or those not yet in; by name or ticket code. Names match anywhere
 * (the trigram index on attendee_name); a code from its start.
 *
 * A page at a time, each starting after the last row shown (`after`, from
 * the page before's `next`), on the (event, name, id) and (event, day, id)
 * indexes: a page costs the same however far down it is and however many
 * guests the event has. `take` re-reads what's on screen in one go.
 */
export async function doorGuests(
	eventId: string,
	options: {
		filter?: DoorFilter;
		query?: string;
		after?: string | null;
		take?: number;
	},
): Promise<{ guests: DoorGuest[]; next: string | null } | null> {
	const user = await getCurrentUser();
	if (!user || !recordId.safeParse(eventId).success) return null;
	const filter: DoorFilter =
		options.filter === "in" || options.filter === "out"
			? options.filter
			: "all";
	const query =
		typeof options.query === "string"
			? options.query.replace(/\s+/g, " ").trim().slice(0, 80)
			: "";
	const take =
		Number.isInteger(options.take) && (options.take ?? 0) > 0
			? Math.min(options.take ?? PAGE, TAKE_MAX)
			: PAGE;
	const after = afterOf(options.after, filter);
	const code = query.replace(/[\s-]/g, "").toUpperCase();
	const matches: Prisma.RegistrationWhereInput[] = query
		? [
				{ attendeeName: { contains: query, mode: "insensitive" } },
				...(code.length >= 4
					? [
							{
								ticketCode: {
									startsWith: `MME-${code.replace(/^MME/, "").slice(0, 4)}`,
								},
							},
						]
					: []),
			]
		: [];

	return asUser(user, async (tx) => {
		const day = await checkInDay(tx, eventId);
		const dayId = day.ok ? day.dayId : null;
		const select = {
			id: true,
			attendeeName: true,
			ticketCode: true,
			ticketType: { select: { name: true } },
			checkIns: {
				where: { eventDayId: dayId },
				select: {
					checkedInAt: true,
					door: { select: { name: true } },
					by: { select: { displayName: true } },
				},
				take: 1,
			},
		} as const;
		type Row = Prisma.RegistrationGetPayload<{ select: typeof select }>;

		let rows: Row[];
		let next: string | null = null;
		if (filter === "in") {
			// Latest in first: today's check-ins, newest id first.
			const ins = await tx.checkIn.findMany({
				where: {
					eventId,
					eventDayId: dayId,
					...(after?.by === "in" ? { id: { lt: after.checkIn } } : {}),
					registration: {
						status: "confirmed",
						...(matches.length ? { OR: matches } : {}),
					},
				},
				orderBy: { id: "desc" },
				take: take + 1,
				select: { id: true, registration: { select } },
			});
			const last = ins[take - 1];
			if (ins.length > take && last) next = last.id.toString();
			rows = ins.slice(0, take).map((c) => c.registration);
		} else {
			const found = await tx.registration.findMany({
				where: {
					eventId,
					status: "confirmed",
					...(matches.length ? { OR: matches } : {}),
					...(filter === "out"
						? { checkIns: { none: { eventDayId: dayId } } }
						: {}),
					// After the last row shown: its name or later, and past
					// it among those with the same name. The first half lets
					// the index start there rather than at the top.
					...(after?.by === "name"
						? {
								AND: [
									{ attendeeName: { gte: after.name } },
									{
										OR: [
											{ attendeeName: { gt: after.name } },
											{ id: { gt: after.id } },
										],
									},
								],
							}
						: {}),
				},
				orderBy: [{ attendeeName: "asc" }, { id: "asc" }],
				take: take + 1,
				select,
			});
			const last = found[take - 1];
			if (found.length > take && last)
				next = JSON.stringify({ n: last.attendeeName, i: last.id });
			rows = found.slice(0, take);
		}
		return {
			next,
			guests: rows.map((r) => {
				const checked = r.checkIns[0];
				return {
					id: r.id,
					name: r.attendeeName,
					ticket: r.ticketType.name,
					code: r.ticketCode,
					in: checked
						? {
								at: checked.checkedInAt.toISOString(),
								by: checked.by?.displayName ?? null,
								door: checked.door?.name ?? null,
							}
						: null,
				};
			}),
		};
	});
}
