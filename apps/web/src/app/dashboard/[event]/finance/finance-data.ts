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
	paymentMethod: true,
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

export const ATTEMPT_SELECT = {
	id: true,
	createdAt: true,
	paidAt: true,
	purchaserName: true,
	purchaserEmail: true,
	quantity: true,
	totalMinor: true,
	status: true,
	lastAttempt: true,
	expiresAt: true,
	refundedPlaces: true,
	paymentMethod: true,
	cfPaymentId: true,
	couponCode: true,
	ticketType: { select: { name: true } },
} as const satisfies Prisma.OrderSelect;

export type Attempt = Prisma.OrderGetPayload<{ select: typeof ATTEMPT_SELECT }>;

/**
 * Every checkout of the event, paid or not, newest first, on the
 * (event_id, created_at) index: the payment attempts list.
 */
export function attemptWhere(
	eventId: string,
	before: Cursor | null,
): Prisma.OrderWhereInput {
	return {
		eventId,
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

/** Checkouts by outcome, for the line above the list: one grouped read. */
export type AttemptCounts = {
	status: string;
	lastAttempt: string | null;
	open: boolean;
	orders: number;
};

export async function attemptCounts(
	tx: Tx,
	eventId: string,
): Promise<AttemptCounts[]> {
	return tx.$queryRaw<AttemptCounts[]>`
		SELECT status,
		       last_attempt AS "lastAttempt",
		       (status = 'pending' AND expires_at > now()) AS open,
		       count(*)::int AS orders
		FROM orders
		WHERE event_id = ${eventId}::uuid
		GROUP BY 1, 2, 3`;
}

/** Paid orders whose money Cashfree hasn't paid out to us yet. */
export type ProcessingInfo = { payments: number; since: Date | null };

export async function processingInfo(
	tx: Tx,
	eventId: string,
): Promise<ProcessingInfo> {
	const [row] = await tx.$queryRaw<ProcessingInfo[]>`
		SELECT count(*)::int AS payments, min(paid_at) AS since
		FROM orders
		WHERE event_id = ${eventId}::uuid
		  AND status = 'paid'
		  AND settled_at IS NULL
		  AND total_minor > 0
		  AND refunded_places < quantity`;
	return row ?? { payments: 0, since: null };
}

/** One day's ticket sales (before refunds), in the event's own zone. */
export type SalesDay = { day: string; sales: bigint; tickets: number };

export async function salesByDay(
	tx: Tx,
	eventId: string,
	timeZone: string,
): Promise<SalesDay[]> {
	return tx.$queryRaw<SalesDay[]>`
		SELECT to_char((paid_at AT TIME ZONE ${timeZone})::date, 'YYYY-MM-DD') AS day,
		       sum(price_minor * quantity)::bigint AS sales,
		       sum(quantity)::int AS tickets
		FROM orders
		WHERE event_id = ${eventId}::uuid
		  AND status = 'paid'
		  AND paid_at IS NOT NULL
		GROUP BY 1
		ORDER BY 1`;
}

/**
 * Every day from the first sale to the last, the days with no sales filled
 * in, at most the last `max` of them.
 */
export function fillDays(rows: readonly SalesDay[], max = 60): SalesDay[] {
	const first = rows[0];
	const last = rows.at(-1);
	if (!first || !last) return [];
	const byDay = new Map(rows.map((r) => [r.day, r]));
	const end = new Date(`${last.day}T00:00:00Z`);
	let start = new Date(`${first.day}T00:00:00Z`);
	const earliest = new Date(end.getTime() - (max - 1) * 86_400_000);
	if (start < earliest) start = earliest;
	const out: SalesDay[] = [];
	for (let t = start.getTime(); t <= end.getTime(); t += 86_400_000) {
		const day = new Date(t).toISOString().slice(0, 10);
		out.push(byDay.get(day) ?? { day, sales: 0n, tickets: 0 });
	}
	return out;
}

/** Which transactions the list shows: a search, and one of the filters. */
export const TX_SHOW = ["all", "processing", "settled", "refunded"] as const;
export type TxShow = (typeof TX_SHOW)[number];
export type TxFilter = { q: string; show: TxShow };

/** The longest search kept; anything past it is cut. */
const SEARCH_MAX = 100;

export function readTxFilter(query: {
	q?: string | string[];
	show?: string | string[];
}): TxFilter {
	const q =
		typeof query.q === "string" ? query.q.trim().slice(0, SEARCH_MAX) : "";
	const show = (TX_SHOW as readonly string[]).includes(String(query.show))
		? (query.show as TxShow)
		: "all";
	return { q, show };
}

/**
 * The search and filter as a condition on orders. An order ID matches
 * itself, a run of digits Cashfree's payment ID, anything else the buyer's
 * name or email; all within the one event the caller asks about.
 */
export function txFilterWhere(f: TxFilter): Prisma.OrderWhereInput {
	const and: Prisma.OrderWhereInput[] = [];
	if (f.q) {
		if (
			/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
				f.q,
			)
		)
			and.push({ id: f.q.toLowerCase() });
		else if (/^\d{6,30}$/.test(f.q)) and.push({ cfPaymentId: f.q });
		else
			and.push({
				OR: [
					{ purchaserName: { contains: f.q, mode: "insensitive" } },
					{ purchaserEmail: { contains: f.q, mode: "insensitive" } },
				],
			});
	}
	if (f.show === "processing")
		and.push({ status: "paid", settledAt: null, totalMinor: { gt: 0n } });
	else if (f.show === "settled") and.push({ settledAt: { not: null } });
	else if (f.show === "refunded") and.push({ refundedMinor: { gt: 0n } });
	return and.length > 0 ? { AND: and } : {};
}

/** Finance's address with a filter, and a page cursor if any. */
export function financeHref(
	base: string,
	f: TxFilter,
	before?: string,
): string {
	const p = new URLSearchParams();
	if (f.q) p.set("q", f.q);
	if (f.show !== "all") p.set("show", f.show);
	if (before) p.set("before", before);
	const s = p.toString();
	return `${base}/finance${s ? `?${s}` : ""}#finance-orders`;
}
