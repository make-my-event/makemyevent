/**
 * When things after an event may go: certificates, and the thank-you and
 * sorry emails. Nothing goes before the event is over (the user's rule).
 * Pure, so it is tested on its own.
 */

/** Late check-ins count: the scanner keeps working a while after the end. */
export const AFTER_END_MS = 2 * 60 * 60 * 1000;
/** When the event is over, for sending: its end, or its start without one. */
export function eventOver(event: {
	startsAt: Date | null;
	endsAt: Date | null;
}): Date | null {
	return event.endsAt ?? event.startsAt;
}
/**
 * When a certificate is first due, or null when it isn't set to send or the
 * event has no date. Never before the event is over.
 */
export function dueAt(
	certificate: { sendMode: string | null; sendAt: Date | null },
	event: { startsAt: Date | null; endsAt: Date | null },
): Date | null {
	const over = eventOver(event);
	// Nothing goes before the event is over (the user's rule). A chosen time
	// earlier than the end, say after the event moved later, waits for it.
	if (!over) return null;
	if (certificate.sendMode === "at")
		return certificate.sendAt && certificate.sendAt > over
			? certificate.sendAt
			: over;
	if (certificate.sendMode !== "after_end") return null;
	return new Date(over.getTime() + AFTER_END_MS);
}
