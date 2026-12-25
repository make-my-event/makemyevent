import "server-only";
import type { OrderSums } from "@makemyevent/core";
import type { Prisma, Tx } from "@makemyevent/db";

/** One ticket's paid orders, or its orders paid with no place, summed. */
export type TicketSums = OrderSums & {
	ticketTypeId: string;
	orders: number;
	/** Orders not yet wholly refunded. */
	open: number;
};

/**
 * Every paid order of the event, summed by ticket and outcome: one indexed
 * pass over (event_id, status), never the orders themselves. Run as the
 * reader: the orders policy lets only those with finance access read them.
 */
export async function ticketSums(
	tx: Tx,
	eventId: string,
): Promise<TicketSums[]> {
	return tx.$queryRaw<TicketSums[]>`
		SELECT ticket_type_id::text AS "ticketTypeId",
		       status,
		       count(*)::int AS orders,
		       (count(*) FILTER (WHERE refunded_places < quantity))::int AS open,
		       sum(quantity)::int AS places,
		       sum(price_minor * quantity)::bigint AS sales,
		       sum(total_minor)::bigint AS "guestPaid",
		       sum(gateway_fee_minor + platform_fee_minor)::bigint AS fees,
		       sum(organizer_share_minor)::bigint AS share,
		       coalesce(sum(organizer_share_minor - refunded_organizer_minor)
		         FILTER (WHERE settled_at IS NOT NULL), 0)::bigint AS "settledShare",
		       sum(refunded_minor)::bigint AS refunded,
		       sum(refunded_organizer_minor)::bigint AS "refundCost"
		FROM orders
		WHERE event_id = ${eventId}::uuid
		  AND status IN ('paid', 'paid_no_place')
		GROUP BY ticket_type_id, status`;
}

/** Guests the team added and recorded as paid to them directly, by how. */
export type RecordedSums = { how: string; guests: number; amount: bigint };

export async function recordedSums(
	tx: Tx,
	eventId: string,
): Promise<RecordedSums[]> {
	return tx.$queryRaw<RecordedSums[]>`
		SELECT paid_how AS how,
		       count(*)::int AS guests,
		       coalesce(sum(paid_amount_minor), 0)::bigint AS amount
		FROM registrations
		WHERE event_id = ${eventId}::uuid
		  AND paid_how IS NOT NULL
		  AND status <> 'cancelled'
		GROUP BY paid_how`;
}

export const TRANSACTION_SELECT = {
	id: true,
	createdAt: true,
	paidAt: true,
	purchaserName: true,
	purchaserEmail: true,
	quantity: true,
	priceMinor: true,
	listPriceMinor: true,
	couponCode: true,
	totalMinor: true,
	gatewayFeeMinor: true,
	platformFeeMinor: true,
	organizerShareMinor: true,
	feePaidBy: true,
	status: true,
	cfPaymentId: true,
	settledAt: true,
	refundedMinor: true,
	refundedOrganizerMinor: true,
	refundedPlaces: true,
	refunds: {
		orderBy: { createdAt: "desc" },
		take: 1,
		select: { id: true, status: true, cfStatus: true },
	},
	ticketType: { select: { name: true } },
} as const satisfies Prisma.OrderSelect;

export type Transaction = Prisma.OrderGetPayload<{
	select: typeof TRANSACTION_SELECT;
}>;

/** Newest first; a page starts before the last one shown. */
export type Cursor = { at: Date; id: string };

/** "2026-12-07T10:00:00.000Z~uuid" from the address, or null. */
export function readCursor(value: string | undefined): Cursor | null {
	if (!value) return null;
	const [at, id] = value.split("~");
	if (!at || !id || !/^[0-9a-f-]{36}$/i.test(id)) return null;
	const date = new Date(at);
	return Number.isNaN(date.getTime()) ? null : { at: date, id };
}

export function writeCursor(row: { createdAt: Date; id: string }): string {
	return `${row.createdAt.toISOString()}~${row.id}`;
}

/** Paid orders, newest first, on the (event_id, created_at) index. */
export function transactionWhere(
	eventId: string,
	before: Cursor | null,
): Prisma.OrderWhereInput {
	return {
		eventId,
		status: { in: ["paid", "paid_no_place"] },
		...(before
			? {
					OR: [
						{ createdAt: { lt: before.at } },
						{ createdAt: before.at, id: { lt: before.id } },
					],
				}
			: {}),
	};
}

export const TRANSACTION_ORDER = [
	{ createdAt: "desc" },
	{ id: "desc" },
] as const satisfies Prisma.OrderOrderByWithRelationInput[];
