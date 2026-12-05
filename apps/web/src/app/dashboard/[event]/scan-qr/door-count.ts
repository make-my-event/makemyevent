import "server-only";
import type { Tx } from "@makemyevent/db";
import { forget, remembered } from "@/lib/shared-cache";

/**
 * Today's "X / Y in", shared by every phone at the event's doors: worked
 * out from the database at most once per few seconds per event (CLAUDE.md:
 * counts from Redis, 2–5 s, never a live count per screen), and forgotten
 * the moment a check-in is made or undone here, so the phone that did it
 * sees its own change at once.
 */

/** in: checked in today; of: places taken; inside: in and not scanned
 * out, when the event has check-out scan on (else null). */
export type DoorCount = { in: number; of: number; inside: number | null };

const TTL_MS = 3000;
const keyOf = (eventId: string) => `door-count:${eventId}`;

type Stored = { day: string; in: number; of: number; inside: number | null };

/**
 * The count for `day` (an event day's id, or null for an event without
 * days). Call only inside the person's own transaction, after it has shown
 * they may see this event: the cache doesn't know who asks.
 */
export function doorCountFor(
	tx: Tx,
	eventId: string,
	day: bigint | null,
	checkout = false,
): Promise<DoorCount> {
	// Keyed by the switch too, so turning it on shows "inside" at once.
	const dayKey = `${day === null ? "all" : day.toString()}:${checkout}`;
	return remembered(
		keyOf(eventId),
		TTL_MS,
		(s): s is Stored =>
			typeof s === "object" &&
			s !== null &&
			(s as Stored).day === dayKey &&
			Number.isSafeInteger((s as Stored).in) &&
			Number.isSafeInteger((s as Stored).of) &&
			((s as Stored).inside === null ||
				Number.isSafeInteger((s as Stored).inside)),
		async () => {
			// One at a time, on the transaction's one connection.
			const checkedIn = await tx.checkIn.count({
				where: { eventId, eventDayId: day },
			});
			const out = checkout
				? await tx.checkIn.count({
						where: { eventId, eventDayId: day, outAt: { not: null } },
					})
				: null;
			const tickets = await tx.ticketType.findMany({
				where: { eventId },
				select: { registeredCount: true },
			});
			return {
				day: dayKey,
				in: checkedIn,
				of: tickets.reduce((sum, t) => sum + Number(t.registeredCount), 0),
				inside: out === null ? null : checkedIn - out,
			};
		},
	).then(({ in: checkedIn, of, inside }) => ({ in: checkedIn, of, inside }));
}

/** After a check-in is made or undone: the next read counts again. */
export function forgetDoorCount(eventId: string): Promise<void> {
	return forget(keyOf(eventId));
}
