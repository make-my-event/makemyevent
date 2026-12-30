import "server-only";
import {
	type Answer,
	answerText,
	FIELD_KIND_INFO,
	type FieldSettings,
	GUEST_PAGE_SIZE,
	type GuestCursor,
	type GuestQuery,
	isFieldKind,
	ticketCodeSearch,
} from "@makemyevent/core";
import type { Prisma, Tx } from "@makemyevent/db";

/** Guests the list shows: everyone with a place, waiting for one, or
 * waiting for the team to accept their application. */
const LISTED = ["confirmed", "waitlisted", "pending"];

export type GuestRow = {
	id: string;
	name: string;
	email: string;
	ticketTypeId: string;
	ticketCode: string;
	source: string;
	status: string;
	registeredAt: Date;
	checkedInAt: Date | null;
	/** Booked together with others: which place, of how many. */
	booking: { seat: number; of: number } | null;
	/** Registered as a team: its name. */
	team: string | null;
	/** Passed on to them by another guest: that guest's name. */
	transferredFrom: string | null;
	/** Waitlisted and offered a place that's still held for them. */
	offered: boolean;
	/** Their application was accepted (Needs approval). */
	approved: boolean;
	/** Paid online with a discount code: the code. */
	coupon: string | null;
	/** Group Guests: the group they're in, if any. */
	groupId: string | null;
	/** Answers by field id, as words, for the optional columns. */
	answers: Record<string, string>;
};

export type GuestColumn = { id: string; label: string };

export type GuestPage = {
	rows: GuestRow[];
	/** Matching guests in all, for "1–50 of 312". */
	total: number;
	/** Where the next page starts; null on the last page. */
	next: GuestCursor | null;
};

/** The list's filter, for a page here and for Export. */
export function guestWhere(
	eventId: string,
	query: GuestQuery,
): Prisma.RegistrationWhereInput {
	const and: Prisma.RegistrationWhereInput[] = [
		query.cancelled
			? { eventId, status: "cancelled" }
			: query.approval === "rejected"
				? { eventId, status: "rejected" }
				: { eventId, status: { in: LISTED } },
	];
	if (query.approval === "pending") and.push({ status: "pending" });
	if (query.approval === "accepted") and.push({ approvedAt: { not: null } });
	if (query.q) {
		const code = ticketCodeSearch(query.q);
		and.push({
			OR: [
				{ attendeeName: { contains: query.q, mode: "insensitive" } },
				{ attendeeEmail: { contains: query.q.toLowerCase() } },
				{ teamName: { contains: query.q, mode: "insensitive" } },
				...(code ? [{ ticketCode: code }] : []),
			],
		});
	}
	if (query.ticket) and.push({ ticketTypeId: query.ticket });
	if (query.source !== "all") and.push({ source: query.source });
	if (query.checked === "in") and.push({ checkIns: { some: {} } });
	if (query.checked === "out") and.push({ checkIns: { none: {} } });
	// Only confirmed guests are ever in a group: "none" is those still out.
	if (query.group === "none") and.push({ status: "confirmed", groupId: null });
	else if (query.group) and.push({ groupId: query.group });
	return { AND: and };
}

/**
 * One page of the list, newest first, keyset-paged on the
 * (event_id, created_at DESC, id DESC) index: the cost of a page does not
 * grow with how far into the list it is. Name and email searches use the
 * trigram indexes; a ticket code, its unique key.
 */
export async function guestPage(
	tx: Tx,
	eventId: string,
	query: GuestQuery,
	fields: readonly { id: string; kind: string; settings: unknown }[],
): Promise<GuestPage> {
	const filter = guestWhere(eventId, query);
	const after = query.after;
	const rows = await tx.registration.findMany({
		where: after
			? {
					AND: [
						filter,
						{
							OR: [
								{ createdAt: { lt: after.at } },
								{ createdAt: after.at, id: { lt: after.id } },
							],
						},
					],
				}
			: filter,
		orderBy: [{ createdAt: "desc" }, { id: "desc" }],
		take: GUEST_PAGE_SIZE + 1,
		select: {
			id: true,
			attendeeName: true,
			attendeeEmail: true,
			ticketTypeId: true,
			ticketCode: true,
			source: true,
			status: true,
			createdAt: true,
			bookingId: true,
			bookingSeat: true,
			teamName: true,
			transferredFrom: { select: { attendeeName: true } },
			offerExpiresAt: true,
			offerLapsedAt: true,
			approvedAt: true,
			groupId: true,
			checkIns: {
				orderBy: { checkedInAt: "desc" },
				take: 1,
				select: { checkedInAt: true },
			},
			answers: {
				select: { fieldId: true, value: true, otherText: true },
			},
		},
	});
	const total = await tx.registration.count({ where: filter });

	// File answers show their file's name; only managers see these rows.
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
	// What answerText needs of each question: its kind and its options.
	// Written through checkForm, so their shape is the form's own.
	const byId = new Map(
		fields.flatMap((field) =>
			isFieldKind(field.kind)
				? [
						[
							field.id,
							{ kind: field.kind, settings: field.settings as FieldSettings },
						] as const,
					]
				: [],
		),
	);
	const page = rows.slice(0, GUEST_PAGE_SIZE);
	const last = page[page.length - 1];
	// How many places each booking on this page has (registrations_booking_id_idx).
	const bookingIds = [
		...new Set(page.flatMap((row) => (row.bookingId ? [row.bookingId] : []))),
	];
	const sizes = new Map(
		bookingIds.length === 0
			? []
			: (
					await tx.registration.groupBy({
						by: ["bookingId"],
						// A place passed on counts once: as its new holder's.
						where: {
							eventId,
							bookingId: { in: bookingIds },
							transferredTo: { is: null },
						},
						_count: { _all: true },
					})
				).map((g) => [g.bookingId, g._count._all] as const),
	);
	// The codes used on this page's online payments: the place's own order,
	// a waiting-list offer's, or its booking's (a group pays on its first).
	const ids = page.map((row) => row.id);
	const coded =
		page.length === 0
			? []
			: await tx.order.findMany({
					where: {
						eventId,
						status: "paid",
						couponCode: { not: null },
						OR: [
							{ registrationId: { in: ids } },
							{ offerRegistrationId: { in: ids } },
							...(bookingIds.length
								? [{ registration: { bookingId: { in: bookingIds } } }]
								: []),
						],
					},
					select: {
						couponCode: true,
						registrationId: true,
						offerRegistrationId: true,
						registration: { select: { bookingId: true } },
					},
				});
	const codeOf = new Map<string, string>();
	for (const order of coded) {
		const code = order.couponCode ?? "";
		for (const key of [
			order.registrationId,
			order.offerRegistrationId,
			order.registration?.bookingId,
		])
			if (key) codeOf.set(key, code);
	}
	return {
		rows: page.map((row) => ({
			id: row.id,
			name: row.attendeeName,
			email: row.attendeeEmail,
			ticketTypeId: row.ticketTypeId,
			ticketCode: row.ticketCode,
			source: row.source,
			status: row.status,
			registeredAt: row.createdAt,
			checkedInAt: row.checkIns[0]?.checkedInAt ?? null,
			booking:
				row.bookingId && row.bookingSeat
					? { seat: row.bookingSeat, of: sizes.get(row.bookingId) ?? 1 }
					: null,
			team: row.teamName,
			transferredFrom: row.transferredFrom?.attendeeName ?? null,
			approved: row.approvedAt !== null,
			groupId: row.groupId,
			offered:
				row.offerLapsedAt === null &&
				row.offerExpiresAt !== null &&
				row.offerExpiresAt.getTime() > Date.now(),
			coupon:
				codeOf.get(row.id) ??
				(row.bookingId ? codeOf.get(row.bookingId) : undefined) ??
				null,
			answers: Object.fromEntries(
				row.answers.flatMap((answer) => {
					const field = byId.get(answer.fieldId);
					if (!field) return [];
					const text = answerText(
						field,
						answer.value as Answer,
						answer.otherText,
						(upload) => fileNames.get(upload),
					);
					return text ? [[answer.fieldId, text]] : [];
				}),
			),
		})),
		total,
		next:
			rows.length > GUEST_PAGE_SIZE && last
				? { at: last.createdAt, id: last.id }
				: null,
	};
}

/** The questions that can be a column: every answered kind, not name or email. */
export function columnsOf(
	fields: readonly {
		id: string;
		kind: string;
		core: string | null;
		label: string;
	}[],
): GuestColumn[] {
	return fields
		.filter(
			(field) =>
				!field.core &&
				isFieldKind(field.kind) &&
				FIELD_KIND_INFO[field.kind].answers,
		)
		.map((field) => ({ id: field.id, label: field.label }));
}
