import "server-only";
import { utcToZoned } from "@makemyevent/core";
import type { Tx } from "@makemyevent/db";

/**
 * Which event day a check-in counts for: today, on the event's own clock,
 * or the day of an earlier arrival time (a late check-in from Guests). An
 * event without days has one check-in in all (null). Checking in
 * on a day the event doesn't run is refused, so a pass can't be used up on
 * the wrong day.
 */
export async function checkInDay(
	tx: Tx,
	eventId: string,
	at: Date = new Date(),
): Promise<
	| {
			ok: true;
			dayId: bigint | null;
			/** Check-out scan is on (Event Page). */
			checkout: boolean;
	  }
	| { ok: false; message: string }
> {
	const event = await tx.event.findUnique({
		where: { id: eventId },
		select: {
			timeZone: true,
			checkoutEnabled: true,
			days: { select: { id: true, day: true } },
		},
	});
	if (!event) return { ok: false, message: "That event was not found." };
	const checkout = event.checkoutEnabled;
	if (event.days.length === 0) return { ok: true, dayId: null, checkout };
	const date = utcToZoned(at, event.timeZone ?? "UTC").date;
	const late = at.getTime() < Date.now() - 60_000;
	const match = event.days.find(
		(d) => d.day.toISOString().slice(0, 10) === date,
	);
	return match
		? { ok: true, dayId: match.id, checkout }
		: {
				ok: false,
				message: late
					? "The event didn't run on that day. Choose one of its days."
					: "The event doesn't run today, so no one can check in yet.",
			};
}
