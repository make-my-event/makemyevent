import "server-only";
import { CashfreeError, createRefund, getRefund } from "./cashfree";
import { type CashfreeRefund, cashfreeRefundId } from "./cashfree-refund";
import { asPayments } from "./db";
import { emailConfigured } from "./email";
import { sendEventEmail } from "./event-email";
import { whenText } from "./event-text";
import { refundHtml, refundSubject, refundText } from "./refund-email.ts";

/**
 * Sending refunds to Cashfree, and learning how they ended.
 *
 * A refund is made in the database first (app.make_refund: its places
 * cancelled, the money booked, all in one transaction), then sent here. How
 * it ends comes only from Cashfree's own record, read by this server with
 * the secret key: Create Refund's answer, or Get Refund when Cashfree's
 * signed refund webhook arrives or the sweep looks. All of them go through
 * one idempotent step (app.settle_refund), as payments do
 * (lib/settle-order.ts).
 *
 * Asked by:
 *   - the Finance page, straight after a refund is asked for or retried;
 *   - Cashfree's refund webhook (app/api/webhooks/cashfree);
 *   - the sweep (app/api/payments/settlements), which also makes the
 *     automatic refunds (paid with no place; a cancelled event) and sends
 *     anything a crash left unsent.
 *
 * Safe to run any number of times, at once too: Cashfree refunds an
 * attempt's id once, and the database ends a refund once.
 */

export type RefundState =
	/** Cashfree has paid it to the guest. */
	| "succeeded"
	/** With Cashfree, still being paid (or on hold there). */
	| "pending"
	/** Cashfree turned it down: the team can retry it. */
	| "failed"
	/** Ended before; or this was an older attempt's news. */
	| "settled"
	/** Cashfree couldn't be asked just now: the sweep tries again. */
	| "retry";

type Due = {
	order_id: string;
	attempt: number;
	amount_minor: bigint;
	currency: string;
	status: string;
};

type Answer = CashfreeRefund;

function log(
	level: "info" | "error",
	event: string,
	detail: Record<string, unknown>,
) {
	const line = JSON.stringify({ event, ...detail });
	if (level === "error") console.error(line);
	else console.info(line);
}

/** Cashfree's answer about one attempt, recorded. */
async function record(
	refundId: string,
	attempt: number,
	answer: Answer,
): Promise<RefundState> {
	let outcome: string | undefined;
	try {
		const rows = await asPayments(
			(tx) => tx.$queryRaw<{ outcome: string }[]>`
				SELECT app.settle_refund(${refundId}::uuid, ${attempt}::smallint,
					${answer.status}, ${answer.cfRefundId}, ${answer.amountMinor},
					${answer.currency}, ${answer.note}) AS outcome`,
		);
		outcome = rows[0]?.outcome;
	} catch (error) {
		const text = error instanceof Error ? error.message : "";
		// Cashfree refunded something other than what was asked: a person
		// must look.
		if (/refund: amount/.test(text))
			log("error", "refund.amount_mismatch", { refund: refundId, attempt });
		else log("error", "refund.database_failed", { refund: refundId, attempt });
		return "retry";
	}
	if (
		outcome === "succeeded" ||
		outcome === "pending" ||
		outcome === "failed"
	) {
		log(outcome === "failed" ? "error" : "info", `refund.${outcome}`, {
			refund: refundId,
			attempt,
			status: answer.status,
		});
		return outcome;
	}
	return "settled";
}

/**
 * Sends a pending refund's current attempt to Cashfree and records the
 * answer. A refusal (Cashfree's 4xx) fails the attempt, so the team sees it
 * and can retry; no answer leaves it for the sweep.
 */
export async function sendRefund(refundId: string): Promise<RefundState> {
	const rows = await asPayments(
		(tx) => tx.$queryRaw<Due[]>`
			SELECT order_id::text, attempt, amount_minor, currency, status
			FROM app.refund_to_send(${refundId}::uuid)`,
	).catch(() => null);
	const due = rows?.[0];
	if (!rows) return "retry";
	if (due?.status !== "pending") return "settled";
	const cashfreeId = cashfreeRefundId(refundId, due.attempt);
	let answer: Answer;
	try {
		answer = await createRefund({
			orderId: due.order_id,
			cashfreeId,
			amountMinor: due.amount_minor,
			note: "Refund from MakeMyEvent",
		});
	} catch (error) {
		const status = error instanceof CashfreeError ? error.status : null;
		const code = error instanceof CashfreeError ? error.code : null;
		// Turned down for what was asked: not worth sending again as is.
		if (status === 400 || status === 404 || status === 422)
			return record(refundId, due.attempt, {
				status: "REFUSED",
				cfRefundId: null,
				amountMinor: due.amount_minor,
				currency: due.currency,
				note: `Cashfree refused it${code ? ` (${code})` : ""}`,
			});
		log("error", "refund.cashfree_unreachable", {
			refund: refundId,
			attempt: due.attempt,
			code,
		});
		return "retry";
	}
	return record(refundId, due.attempt, answer);
}

/**
 * Reads one attempt from Cashfree and records it. An attempt Cashfree
 * never got is sent now.
 */
export async function checkRefund(
	refundId: string,
	attempt: number,
	orderId: string,
): Promise<RefundState> {
	const cashfreeId = cashfreeRefundId(refundId, attempt);
	let answer: Answer | null;
	try {
		answer = await getRefund(orderId, cashfreeId, true);
	} catch (error) {
		log("error", "refund.cashfree_unreachable", {
			refund: refundId,
			attempt,
			code: error instanceof CashfreeError ? error.code : null,
		});
		return "retry";
	}
	if (!answer) return sendRefund(refundId);
	return record(refundId, attempt, answer);
}

type NoticeRow = {
	refund_id: string;
	event_id: string;
	event_title: string;
	starts_at: Date | null;
	time_zone: string | null;
	reason: "organizer" | "no_place" | "event_cancelled";
	amount_minor: bigint;
	purchaser_name: string;
	purchaser_email: string;
	host_email: string;
	guests: string[];
	whole: boolean;
};

/**
 * Emails each buyer whose refund Cashfree has taken, once (lib/refund-email.ts),
 * through the event's own mail server when it has one. Marked sent only
 * after it goes, so a failure is tried again by the next sweep; the send's
 * idempotency key keeps two runs at once from doubling it. Returns how many
 * went.
 */
export async function sendRefundNotices(limit = 20): Promise<number> {
	if (!emailConfigured()) return 0;
	const due = await asPayments(
		(tx) => tx.$queryRaw<NoticeRow[]>`
			SELECT refund_id::text, event_id::text, event_title, starts_at,
				time_zone, reason, amount_minor, purchaser_name, purchaser_email,
				host_email, guests, whole
			FROM app.refund_notices_due(${limit})`,
	);
	let sent = 0;
	for (const row of due) {
		const details = {
			reason: row.reason,
			eventTitle: row.event_title,
			when: whenText(row.starts_at, row.time_zone),
			purchaserName: row.purchaser_name,
			amountMinor: row.amount_minor,
			guests: row.guests,
			whole: row.whole,
		};
		const result = await sendEventEmail(row.event_id, {
			to: row.purchaser_email,
			subject: refundSubject(details),
			html: refundHtml(details),
			text: refundText(details),
			replyTo: row.host_email,
			idempotencyKey: `refund-notice-${row.refund_id}`,
		});
		if (!result.ok) {
			log("error", "refund.notice_failed", {
				refund: row.refund_id,
				retry: result.retry,
			});
			continue;
		}
		await asPayments(
			(tx) => tx.$queryRaw`SELECT app.refund_noticed(${row.refund_id}::uuid)`,
		);
		sent += 1;
	}
	return sent;
}

export type RefundReport = {
	/** Automatic refunds made this run, and those the balance couldn't cover. */
	made: number;
	waiting: number;
	sent: number;
	succeeded: number;
	failed: number;
	retry: number;
	/** Buyers emailed that their refund is on its way. */
	emailed: number;
};

const BATCH = 100;
const AT_ONCE = 4;
/** How long a refund rests with Cashfree before the sweep asks again. */
const RECHECK = "30 minutes";

/**
 * The sweep: makes the automatic refunds, sends what is unsent, and asks
 * Cashfree about refunds it has had for a while. Throws only when the
 * database can't be reached.
 */
export async function syncRefunds(): Promise<RefundReport> {
	const report: RefundReport = {
		made: 0,
		waiting: 0,
		sent: 0,
		succeeded: 0,
		failed: 0,
		retry: 0,
		emailed: 0,
	};
	const [queued] = await asPayments(
		(tx) => tx.$queryRaw<{ created: number; skipped: number }[]>`
			SELECT created, skipped FROM app.queue_auto_refunds(${BATCH})`,
	);
	report.made = queued?.created ?? 0;
	report.waiting = queued?.skipped ?? 0;
	const due = await asPayments(
		(tx) => tx.$queryRaw<
			{ refund_id: string; order_id: string; attempt: number; sent: boolean }[]
		>`
			SELECT refund_id::text, order_id::text, attempt, sent
			FROM app.refunds_due(${BATCH}, ${RECHECK}::interval)`,
	);
	for (let i = 0; i < due.length; i += AT_ONCE) {
		const outcomes = await Promise.all(
			due.slice(i, i + AT_ONCE).map((r) =>
				r.sent
					? checkRefund(r.refund_id, r.attempt, r.order_id)
					: sendRefund(r.refund_id).then((s) => {
							if (s !== "retry") report.sent += 1;
							return s;
						}),
			),
		);
		for (const outcome of outcomes) {
			if (outcome === "succeeded") report.succeeded += 1;
			else if (outcome === "failed") report.failed += 1;
			else if (outcome === "retry") report.retry += 1;
		}
	}
	if (report.waiting > 0)
		log("error", "refund.balance_short", { orders: report.waiting });
	// An email failing never stops the money: noted, and tried next sweep.
	report.emailed = await sendRefundNotices(BATCH).catch(() => {
		log("error", "refund.notices_failed", {});
		return 0;
	});
	return report;
}
