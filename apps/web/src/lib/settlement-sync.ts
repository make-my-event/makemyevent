import "server-only";
import { CashfreeError, getSettlement } from "./cashfree";
import { asPayments } from "./db";

/**
 * The settlement sweep: asks Cashfree, order by order, whether each paid
 * order's money has been paid out to us, and records the ones it has
 * (app.record_settlement). Recorded, an organizer's share moves from
 * processing to available, which is all a withdrawal can take.
 *
 * Called by a QStash schedule (app/api/payments/settlements) a few times a
 * day. Safe to run again at any time, at once too: each order is recorded
 * once, by its one settlement. Cashfree never settles on the day of the
 * payment, so orders paid within MIN_AGE aren't asked about yet. The oldest
 * waiting are asked first, BATCH at most per run, a few at a time.
 */

const BATCH = 200;
const AT_ONCE = 4;
const MIN_AGE = "12 hours";
/** A run stops asking after this many failures in a row: Cashfree is down. */
const GIVE_UP_AFTER = 5;

export type SettlementReport = {
	asked: number;
	settled: number;
	waiting: number;
	failed: number;
	/** Cashfree's record didn't fit the order: a person should look. */
	mismatched: number;
};

type Waiting = { order_id: string };

function log(event: string, detail: Record<string, unknown>) {
	console.error(JSON.stringify({ event, ...detail }));
}

export async function syncSettlements(): Promise<SettlementReport> {
	const report: SettlementReport = {
		asked: 0,
		settled: 0,
		waiting: 0,
		failed: 0,
		mismatched: 0,
	};
	const orders = await asPayments(
		(tx) => tx.$queryRaw<Waiting[]>`
			SELECT order_id::text FROM app.unsettled_orders(${BATCH}, ${MIN_AGE}::interval)`,
	);
	let failedInARow = 0;
	for (let i = 0; i < orders.length; i += AT_ONCE) {
		if (failedInARow >= GIVE_UP_AFTER) break;
		const batch = orders.slice(i, i + AT_ONCE);
		const outcomes = await Promise.all(batch.map((o) => settleOne(o.order_id)));
		for (const outcome of outcomes) {
			report.asked += 1;
			report[outcome] += 1;
			failedInARow = outcome === "failed" ? failedInARow + 1 : 0;
		}
	}
	return report;
}

async function settleOne(
	orderId: string,
): Promise<"settled" | "waiting" | "failed" | "mismatched"> {
	let record: Awaited<ReturnType<typeof getSettlement>>;
	try {
		record = await getSettlement(orderId);
	} catch (error) {
		log("settlement.cashfree_failed", {
			order: orderId,
			code: error instanceof CashfreeError ? error.code : null,
			status: error instanceof CashfreeError ? error.status : null,
		});
		return "failed";
	}
	if (record.state === "waiting") {
		if (record.status === "FAILED")
			log("settlement.failed_at_cashfree", { order: orderId });
		return "waiting";
	}
	try {
		await asPayments(
			(tx) => tx.$queryRaw`
				SELECT app.record_settlement(
					${orderId}::uuid, ${record.settlementId}, ${record.utr},
					${record.paymentMinor}, ${record.currency},
					${record.settledMinor}, ${record.at}
				)`,
		);
		return "settled";
	} catch (error) {
		const text = error instanceof Error ? error.message : "";
		if (/settlement: /.test(text)) {
			log("settlement.mismatch", {
				order: orderId,
				reason: text.match(/settlement: [a-z ]+/)?.[0] ?? "",
			});
			return "mismatched";
		}
		log("settlement.database_failed", { order: orderId });
		return "failed";
	}
}
