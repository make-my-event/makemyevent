import { csvLine } from "@makemyevent/core";
import { BULK_LIMITS } from "@makemyevent/db";
import { asUser } from "@/lib/db";
import { limited } from "@/lib/rate-limit";
import { loadManagedEvent } from "../../load-event";
import { exactTime } from "../../overview/time-ago";

/** Seconds this route may run: BULK_LIMITS and room to send the file. */
export const maxDuration = 60;

/** Far beyond any event; one export never reads more. */
const EXPORT_LIMIT = 100_000;

/**
 * Who got which goodie, as CSV: every hand-out, taken-back ones marked.
 * Only those who manage the event reach this section, and each download is
 * written to the audit log in the transaction that reads it, as the guest
 * list's is (it holds guests' names and emails).
 */
export async function GET(
	_request: Request,
	{ params }: { params: Promise<{ event: string }> },
) {
	const { event: slug } = await params;
	const event = await loadManagedEvent(slug, "goodies");
	const slow = await limited("guest.export", { user: event.viewer.id });
	if (slow)
		return new Response(slow.message, {
			status: 429,
			headers: {
				"Retry-After": String(slow.retryAfter),
				"Cache-Control": "no-store",
			},
		});

	const body = await asUser(
		event.viewer,
		async (tx) => {
			const rows = await tx.goodieHandout.findMany({
				where: { eventId: event.id },
				orderBy: [{ givenAt: "asc" }, { id: "asc" }],
				take: EXPORT_LIMIT,
				select: {
					units: true,
					givenAt: true,
					undoneAt: true,
					goodie: { select: { name: true } },
					registration: {
						select: {
							attendeeName: true,
							attendeeEmail: true,
							ticketCode: true,
							ticketType: { select: { name: true } },
						},
					},
					eventDay: { select: { day: true } },
					by: { select: { displayName: true } },
					door: { select: { name: true } },
				},
			});
			let csv = `﻿${csvLine([
				"Item",
				"Units",
				"Name",
				"Email",
				"Ticket",
				"Ticket code",
				"Day",
				"Given at",
				"Given by",
				"Door",
				"Taken back at",
			])}`;
			for (const r of rows)
				csv += csvLine([
					r.goodie.name,
					String(r.units),
					r.registration.attendeeName,
					r.registration.attendeeEmail,
					r.registration.ticketType.name,
					r.registration.ticketCode,
					r.eventDay ? r.eventDay.day.toISOString().slice(0, 10) : "",
					exactTime(r.givenAt, event.timeZone),
					r.by?.displayName ?? "",
					r.door?.name ?? "",
					r.undoneAt ? exactTime(r.undoneAt, event.timeZone) : "",
				]);
			await tx.auditLog.create({
				data: {
					eventId: event.id,
					action: "goodies.export",
					details: { count: rows.length },
				},
			});
			return csv;
		},
		BULK_LIMITS,
	);

	const date = new Date().toISOString().slice(0, 10);
	return new Response(new Blob([body]).stream(), {
		headers: {
			"Content-Type": "text/csv; charset=utf-8",
			"Content-Disposition": `attachment; filename="${slug}-goodies-${date}.csv"`,
			"Cache-Control": "no-store",
		},
	});
}
