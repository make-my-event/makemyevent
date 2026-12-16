import "server-only";
import type { OrgEventMoney } from "@makemyevent/core";
import type { Tx } from "@makemyevent/db";

/** One event's money on the organization's Finance page. */
export type OrgEventRow = OrgEventMoney & {
	eventId: string;
	title: string;
	slug: string;
	startsAt: Date;
	endsAt: Date | null;
};

/**
 * Every event of the organization that sold or paid out anything, with its
 * totals: one grouped read (app.org_finance), which refuses anyone but its
 * owner and admins at the second step.
 */
export async function orgFinance(
	tx: Tx,
	orgId: string,
): Promise<OrgEventRow[]> {
	const rows = await tx.$queryRaw<
		{
			event_id: string;
			title: string;
			slug: string;
			status: string;
			starts_at: Date;
			ends_at: Date | null;
			sales: bigint;
			share: bigint;
			settled: bigint;
			paid_out: bigint;
			requested: bigint;
			opens_at: Date | null;
		}[]
	>`SELECT event_id, title, slug, status, starts_at, ends_at, sales, share,
			settled, paid_out, requested, opens_at
		FROM app.org_finance(${orgId}::uuid)`;
	return rows.map((r) => ({
		eventId: r.event_id,
		title: r.title,
		slug: r.slug,
		status: r.status,
		startsAt: r.starts_at,
		endsAt: r.ends_at,
		sales: r.sales,
		share: r.share,
		settled: r.settled,
		paidOut: r.paid_out,
		requested: r.requested,
		opensAt: r.opens_at,
	}));
}

/** The organization's latest withdrawals, newest first. */
export const WITHDRAWALS_SHOWN = 200;

export type OrgWithdrawal = {
	id: string;
	batchId: string | null;
	amountMinor: bigint;
	method: string;
	destinationHint: string;
	ifsc: string | null;
	heldUntil: Date | null;
	status: string;
	utr: string | null;
	reason: string | null;
	createdAt: Date;
	decidedAt: Date | null;
	event: { title: string };
};

export function orgWithdrawals(
	tx: Tx,
	orgId: string,
): Promise<OrgWithdrawal[]> {
	return tx.withdrawal.findMany({
		where: { event: { organizationId: orgId } },
		orderBy: { createdAt: "desc" },
		take: WITHDRAWALS_SHOWN,
		select: {
			id: true,
			batchId: true,
			amountMinor: true,
			method: true,
			destinationHint: true,
			ifsc: true,
			heldUntil: true,
			status: true,
			utr: true,
			reason: true,
			createdAt: true,
			decidedAt: true,
			event: { select: { title: true } },
		},
	});
}

/**
 * One press of Withdraw, as a row: its requests together (or a request
 * made from an event's own page, alone). Requests cancelled one by one
 * drop out of the amount while the rest still stand.
 */
export type WithdrawalGroup = {
	key: string;
	batchId: string | null;
	withdrawalId: string;
	amount: bigint;
	events: string[];
	destinations: string[];
	status: string;
	heldUntil: Date | null;
	utr: string | null;
	reason: string | null;
	createdAt: Date;
	decidedAt: Date | null;
};

const STATUS_ORDER = ["requested", "paid", "rejected", "cancelled"];

export function groupWithdrawals(
	rows: readonly OrgWithdrawal[],
): WithdrawalGroup[] {
	const groups = new Map<string, OrgWithdrawal[]>();
	for (const row of rows) {
		const key = row.batchId ?? row.id;
		const list = groups.get(key);
		if (list) list.push(row);
		else groups.set(key, [row]);
	}
	return [...groups.entries()].map(([key, members]) => {
		// What the group is: its strongest standing state; cancelled only
		// when everything in it was.
		const status =
			STATUS_ORDER.find((s) => members.some((m) => m.status === s)) ??
			"cancelled";
		const counted = members.filter((m) => m.status === status);
		const first = members[0] as OrgWithdrawal;
		const now = Date.now();
		const held = counted
			.map((m) => m.heldUntil)
			.filter((at): at is Date => at !== null && at.getTime() > now)
			.sort((a, b) => b.getTime() - a.getTime());
		return {
			key,
			batchId: first.batchId,
			withdrawalId: first.id,
			amount: counted.reduce((n, m) => n + m.amountMinor, 0n),
			events: counted.map((m) => m.event.title),
			destinations: [
				...new Set(
					counted.map((m) =>
						m.method === "upi"
							? `UPI ID ${m.destinationHint}`
							: `bank account ${m.destinationHint}${m.ifsc ? ` · ${m.ifsc}` : ""}`,
					),
				),
			],
			status,
			heldUntil: status === "requested" ? (held[0] ?? null) : null,
			utr: counted.find((m) => m.utr)?.utr ?? null,
			reason: counted.find((m) => m.reason)?.reason ?? null,
			createdAt: first.createdAt,
			decidedAt: counted.find((m) => m.decidedAt)?.decidedAt ?? null,
		};
	});
}
