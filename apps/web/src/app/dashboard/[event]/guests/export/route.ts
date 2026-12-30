import {
	type Answer,
	answerText,
	csvLine,
	type FieldSettings,
	groupName,
	guestPaymentText,
	isFieldKind,
	readGuestQuery,
	recordId,
} from "@makemyevent/core";
import { BULK_LIMITS, type Prisma } from "@makemyevent/db";
import { asUser } from "@/lib/db";
import { limited } from "@/lib/rate-limit";
import { loadManagedEvent } from "../../load-event";
import { exactTime } from "../../overview/time-ago";
import { guestWhere } from "../guests-data";

type ExportRow = {
	id: string;
	attendeeName: string;
	attendeeEmail: string;
	ticketTypeId: string;
	ticketCode: string;
	status: string;
	source: string;
	paidHow: string | null;
	paidAmountMinor: bigint | null;
	createdAt: Date;
	teamName: string | null;
	groupId: string | null;
	checkIns: { checkedInAt: Date; door: { name: string } | null }[];
	answers: { fieldId: string; value: unknown; otherText: string | null }[];
};

/** Seconds this route may run: BULK_LIMITS and room to send the file. */
export const maxDuration = 60;

/** Far beyond any event; one export never reads more. */
const EXPORT_LIMIT = 50_000;
const CHUNK = 1000;
/** Guests one Export of a selection takes: a page of the list. */
const MAX_PICKED = 50;

const STATUS: Record<string, string> = {
	confirmed: "Confirmed",
	waitlisted: "Waitlist",
	cancelled: "Cancelled",
};
const SOURCE: Record<string, string> = {
	self: "Registered",
	invite: "Invited",
	bulk: "Imported",
};

/**
 * The guest list as CSV: the list's current search and filters, every
 * guest they match, with their answers. Only those who manage the event
 * may export (it is personal data leaving the product), and every export
 * is written to the audit log, in the same transaction that reads it.
 *
 * Cells that a spreadsheet would run as a formula are written as text
 * (csvCell), and the file starts with a byte-order mark so Excel reads it
 * as UTF-8.
 */
export async function GET(
	request: Request,
	{ params }: { params: Promise<{ event: string }> },
) {
	const { event: slug } = await params;
	const event = await loadManagedEvent(slug, "guests");
	if (event.role === "volunteer")
		return new Response("Only those who manage the event can export guests.", {
			status: 403,
		});
	const slow = await limited("guest.export", { user: event.viewer.id });
	if (slow)
		return new Response(slow.message, {
			status: 429,
			headers: {
				"Retry-After": String(slow.retryAfter),
				"Cache-Control": "no-store",
			},
		});
	const search = new URL(request.url).searchParams;
	const query = readGuestQuery(Object.fromEntries(search));
	// Guests picked on the list (the selection bar's Export): those, cancelled
	// or not, and nothing else. Anything malformed exports nobody.
	const picked = search.has("ids")
		? (search.get("ids") ?? "").split(",").slice(0, MAX_PICKED + 1)
		: null;
	if (
		picked &&
		(picked.length > MAX_PICKED ||
			!picked.every((id) => recordId.safeParse(id).success))
	)
		return new Response("Choose up to 50 guests to export.", { status: 400 });
	const filter: Prisma.RegistrationWhereInput = picked
		? { eventId: event.id, id: { in: picked } }
		: guestWhere(event.id, { ...query, after: null });

	const body = await asUser(
		event.viewer,
		async (tx) => {
			const fields = (
				await tx.formField.findMany({
					where: { eventId: event.id, archivedAt: null, core: null },
					orderBy: { position: "asc" },
					select: { id: true, kind: true, label: true, settings: true },
				})
			).filter((f) => isFieldKind(f.kind) && f.kind !== "heading");
			const tickets = new Map(event.ticketTypes.map((t) => [t.id, t]));
			// A Team column only where a ticket is booked by teams.
			const teams = event.ticketTypes.some((t) => t.booking === "team");
			// A Group column once the event has groups, on or off.
			const groups = new Map(
				(
					await tx.eventGroup.findMany({
						where: { eventId: event.id },
						select: { id: true, position: true, name: true },
					})
				).map((g) => [g.id, groupName(g)]),
			);

			let csv = `﻿${csvLine([
				"Name",
				"Email",
				"Ticket",
				"Ticket code",
				...(teams ? ["Team"] : []),
				...(groups.size ? ["Group"] : []),
				"Status",
				"Joined by",
				"Payment",
				"Registered",
				"Checked in",
				"Door",
				...fields.map((f) => f.label),
			])}`;
			let count = 0;
			let after: { at: Date; id: string } | null = null;
			while (count < EXPORT_LIMIT) {
				const cursor: { at: Date; id: string } | null = after;
				const rows: ExportRow[] = await tx.registration.findMany({
					where: cursor
						? {
								AND: [
									filter,
									{
										OR: [
											{ createdAt: { lt: cursor.at } },
											{ createdAt: cursor.at, id: { lt: cursor.id } },
										],
									},
								],
							}
						: filter,
					orderBy: [{ createdAt: "desc" }, { id: "desc" }],
					take: CHUNK,
					select: {
						id: true,
						attendeeName: true,
						attendeeEmail: true,
						ticketTypeId: true,
						ticketCode: true,
						status: true,
						source: true,
						paidHow: true,
						paidAmountMinor: true,
						createdAt: true,
						teamName: true,
						groupId: true,
						checkIns: {
							orderBy: { checkedInAt: "asc" },
							take: 1,
							select: { checkedInAt: true, door: { select: { name: true } } },
						},
						answers: {
							select: { fieldId: true, value: true, otherText: true },
						},
					},
				});
				// A file answer is its file's name: the file itself is opened
				// from the guest panel, so no link leaves with the CSV.
				const fileNames = new Map(
					(
						await tx.formUpload.findMany({
							where: {
								registrationId: { in: rows.map((row) => row.id) },
								status: "ready",
							},
							select: { id: true, name: true },
						})
					).map((f) => [f.id, f.name]),
				);
				for (const row of rows) {
					const answers = new Map(row.answers.map((a) => [a.fieldId, a]));
					const checked = row.checkIns[0]?.checkedInAt;
					const ticket = tickets.get(row.ticketTypeId);
					csv += csvLine([
						row.attendeeName,
						row.attendeeEmail,
						ticket?.name ?? "",
						row.ticketCode,
						...(teams ? [row.teamName ?? ""] : []),
						...(groups.size
							? [row.groupId ? (groups.get(row.groupId) ?? "") : ""]
							: []),
						STATUS[row.status] ?? row.status,
						SOURCE[row.source] ?? row.source,
						guestPaymentText({
							source: row.source,
							priceMinor: ticket?.priceMinor ?? 0n,
							paidHow: row.paidHow,
							paidAmountMinor: row.paidAmountMinor,
						}) ?? "",
						exactTime(row.createdAt, event.timeZone),
						checked ? exactTime(checked, event.timeZone) : "",
						row.checkIns[0]?.door?.name ?? "",
						...fields.map((field) => {
							const answer = answers.get(field.id);
							return answer && isFieldKind(field.kind)
								? answerText(
										{
											kind: field.kind,
											settings: field.settings as FieldSettings,
										},
										answer.value as Answer,
										answer.otherText,
										(upload) => fileNames.get(upload),
									)
								: "";
						}),
					]);
				}
				count += rows.length;
				const last = rows[rows.length - 1];
				if (rows.length < CHUNK || !last) break;
				after = { at: last.createdAt, id: last.id };
			}
			await tx.auditLog.create({
				data: {
					eventId: event.id,
					action: "guests.export",
					details: {
						count,
						...(picked ? { selected: picked.length } : {}),
						filters: {
							q: query.q || null,
							ticket: query.ticket,
							checked: query.checked,
							source: query.source,
							cancelled: query.cancelled,
						},
					},
				},
			});
			return csv;
		},
		BULK_LIMITS,
	);

	const date = new Date().toISOString().slice(0, 10);
	// Streamed: the host caps a response sent whole at 4.5 MB, and a big
	// event's list is larger.
	return new Response(new Blob([body]).stream(), {
		headers: {
			"Content-Type": "text/csv; charset=utf-8",
			"Content-Disposition": `attachment; filename="${slug}-guests-${date}.csv"`,
			"Cache-Control": "no-store",
		},
	});
}
