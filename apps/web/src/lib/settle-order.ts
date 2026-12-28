import "server-only";
import { CashfreeError, getOrder, getPayments } from "./cashfree";
import { asPayments, asVisitor } from "./db";
import { emailConfigured } from "./email";
import { emailPasses, PASS_MAIL_EVENT } from "./pass-mail";
import { masterKey } from "./pass-token";
import { syncRefunds } from "./refunds";
import { forget } from "./shared-cache";

/**
 * Settles one order from Cashfree's own record: the one way an order
 * becomes paid.
 *
 * Asked by three things, so a payment is never lost and a guest never
 * waits (the pattern of Stripe's "fulfil from the webhook and the landing
 * page" and Juspay Hyperswitch's payment sync):
 *   - Cashfree's signature-verified webhook (app/api/webhooks/cashfree);
 *   - the order page the guest returns to (app/orders/[token]);
 *   - the scheduled sync, through QStash (app/api/payments/sync).
 *
 * Whoever asks, this server asks Cashfree itself, with the secret key
 * (Get Order, then Get Payments for an Order), and settles only when
 * Cashfree says the order is PAID, by a successful payment, for exactly
 * the order's amount and currency (app.settle_payment checks those again,
 * under the event's lock). Nothing a browser sends is read: the trigger is
 * only a reason to look.
 *
 * Safe to run any number of times, at once too: the database settles an
 * order once and answers "already" after; only the run that settled it
 * emails the pass.
 */

export type SettleState =
	/** Settled now: a new place, pass emailed. */
	| "paid"
	/** Paid now, but no place could be given: a refund is owed. */
	| "no_place"
	/** Settled before, by another run. */
	| "settled"
	/** Not paid yet; the last attempt failed or was abandoned. */
	| "declined"
	/** Not paid yet, and may still be. */
	| "pending"
	/** Cashfree closed it unpaid (expired or terminated): nothing to do. */
	| "closed"
	/** Cashfree couldn't be asked just now: try again later. */
	| "retry"
	/** Something that needs a person: logged loudly. */
	| "needs_attention"
	/** No such order. */
	| "unknown";

type Summary = {
	status: "pending" | "paid" | "expired" | "paid_no_place";
	last_attempt: string | null;
};

type Settled = {
	outcome: "paid" | "already" | "no_place";
	registration_id: string | null;
	ticket_code: string | null;
	event_id: string;
	attendee_name: string;
	attendee_email: string;
	ticket_name: string;
};

function log(
	level: "info" | "error",
	event: string,
	detail: Record<string, unknown>,
) {
	const line = JSON.stringify({ event, ...detail });
	if (level === "error") console.error(line);
	else console.info(line);
}

export async function settleOrder(
	orderId: string,
	source: "webhook" | "return" | "sync",
): Promise<SettleState> {
	const ours = await asVisitor(
		(tx) =>
			tx.$queryRaw<Summary[]>`
			SELECT status, last_attempt FROM app.order_summary(${orderId}::uuid)`,
	);
	const order = ours[0];
	if (!order) return "unknown";
	if (order.status === "paid" || order.status === "paid_no_place")
		return "settled";

	let record: Awaited<ReturnType<typeof getOrder>>;
	try {
		record = await getOrder(orderId);
	} catch (error) {
		log("error", "settle.cashfree_unreachable", {
			order: orderId,
			source,
			code: error instanceof CashfreeError ? error.code : null,
		});
		return "retry";
	}

	if (record.status !== "PAID") {
		let latest: Awaited<ReturnType<typeof getPayments>>[number] | undefined;
		try {
			latest = (await getPayments(orderId))[0];
		} catch {
			latest = undefined;
		}
		const failed =
			latest?.status === "FAILED" || latest?.status === "USER_DROPPED";
		if (failed && latest && order.last_attempt !== latest.status)
			await asPayments(
				(tx) =>
					tx.$executeRaw`SELECT app.note_failed_attempt(${orderId}::uuid, ${latest.status})`,
			);
		if (record.status === "EXPIRED" || record.status === "TERMINATED")
			return "closed";
		return failed ? "declined" : "pending";
	}

	let paid: Awaited<ReturnType<typeof getPayments>>[number] | undefined;
	try {
		paid = (await getPayments(orderId)).find((p) => p.status === "SUCCESS");
	} catch (error) {
		log("error", "settle.cashfree_unreachable", {
			order: orderId,
			source,
			code: error instanceof CashfreeError ? error.code : null,
		});
		return "retry";
	}
	if (
		!paid ||
		paid.amountMinor !== record.amountMinor ||
		paid.currency !== record.currency
	) {
		log("error", "settle.paid_without_matching_payment", {
			order: orderId,
			source,
		});
		return "needs_attention";
	}

	let settled: Settled | undefined;
	// One row per place: a group booking has several.
	let places: Settled[] = [];
	try {
		const rows = await asPayments(
			(tx) => tx.$queryRaw<Settled[]>`
				SELECT * FROM app.settle_payment(
					${orderId}::uuid, ${paid.cfPaymentId},
					${paid.amountMinor}, ${paid.currency}
				)`,
		);
		settled = rows[0];
		places = rows;
	} catch (error) {
		const text = error instanceof Error ? error.message : "";
		if (/amount mismatch/.test(text)) {
			// Cashfree charged something other than this order's total.
			log("error", "settle.amount_mismatch", { order: orderId, source });
			return "needs_attention";
		}
		log("error", "settle.database_failed", { order: orderId, source });
		return "retry";
	}
	if (!settled) return "retry";
	await notePaymentMethod(orderId, paid);
	if (settled.outcome === "already") return "settled";
	if (settled.outcome === "no_place") {
		// Paid, but no place to give: refunded in full, automatically. If
		// this doesn't get it to Cashfree, the sweep does.
		log("error", "settle.paid_no_place", { order: orderId, source });
		await syncRefunds().catch(() => {
			log("error", "settle.refund_not_started", { order: orderId, source });
		});
		return "no_place";
	}

	log("info", "settle.order_paid", { order: orderId, source });
	await forget(`places:${settled.event_id}`);
	await sendPasses(orderId, settled, places);
	return "paid";
}

/**
 * How the guest paid, for Finance: noted for this order's own successful
 * payment, once (app.note_payment_method). Only a label: a failure here
 * never holds up the settled order.
 */
async function notePaymentMethod(
	orderId: string,
	paid: { cfPaymentId: string; method: string | null },
) {
	if (!paid.method) return;
	await asPayments(
		(tx) =>
			tx.$executeRaw`SELECT app.note_payment_method(
				${orderId}::uuid, ${paid.cfPaymentId}, ${paid.method})`,
	).catch(() => {
		log("error", "settle.payment_method_not_noted", { order: orderId });
	});
}

/** The passes, emailed once, by the run that settled the order. */
async function sendPasses(
	orderId: string,
	settled: Settled,
	places: Settled[],
) {
	const master = masterKey();
	if (
		!master ||
		!emailConfigured() ||
		!settled.registration_id ||
		!settled.ticket_code
	) {
		log("error", "settle.pass_email_skipped", { order: orderId });
		return;
	}
	const event = await asVisitor((tx) =>
		tx.event.findUnique({
			where: { id: settled.event_id },
			select: { id: true, ...PASS_MAIL_EVENT },
		}),
	).catch(() => null);
	if (!event) {
		log("error", "settle.pass_email_skipped", { order: orderId });
		return;
	}
	const sent = await emailPasses(
		master,
		event,
		{
			attendeeName: settled.attendee_name,
			attendeeEmail: settled.attendee_email,
			ticketName: settled.ticket_name,
		},
		places.flatMap((p) =>
			p.registration_id && p.ticket_code
				? [
						{
							id: p.registration_id,
							ticketCode: p.ticket_code,
							attendeeName: p.attendee_name,
							attendeeEmail: p.attendee_email,
						},
					]
				: [],
		),
	);
	if (!sent.ok) log("error", "settle.pass_email_failed", { order: orderId });
}
