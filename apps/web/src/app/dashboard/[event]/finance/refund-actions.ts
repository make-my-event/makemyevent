"use server";

import { recordId, type RefundKind } from "@makemyevent/core";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { asUser } from "@/lib/db";
import { limited } from "@/lib/rate-limit";
import { type RefundState, sendRefund, sendRefundNotices } from "@/lib/refunds";
import { actingUser, sensitiveAction } from "@/lib/require-user";
import { forget } from "@/lib/shared-cache";
import { runWaitlist } from "@/lib/waitlist";
import { KEY_PATTERN } from "./withdraw-refusals";

/**
 * Refunds from the event's Finance page: what an order's places are, asking
 * for a refund, and asking again after Cashfree refused one. Every rule and
 * every amount is the database's (app.request_refund, app.retry_refund);
 * this sends the refund to Cashfree (lib/refunds.ts) and says what happened
 * in words.
 */

export type RefundPlace = {
	seat: number;
	name: string;
	email: string;
	/** confirmed, waitlisted or cancelled */
	status: string;
	refunded: boolean;
};

export type RefundOptions = {
	orderId: string;
	buyer: string;
	team: boolean;
	places: RefundPlace[];
	feePaidBy: "guest" | "organizer";
	quantity: number;
	refundedPlaces: number;
	totalMinor: string;
	gatewayFeeMinor: string;
	platformFeeMinor: string;
	organizerShareMinor: string;
	/** Past Cashfree's six months: can't be refunded through it. */
	tooOld: boolean;
};

export type RefundResult =
	| { ok: true; message: string }
	| { ok: false; message: string }
	| null;

const REFUSALS: Record<string, string> = {
	"not allowed": "You can't refund this order.",
	"not paid": "This order isn't paid, so there is nothing to refund.",
	"too old":
		"It was paid more than six months ago: Cashfree can't refund it any more.",
	"bad kind": "That kind of refund isn't possible on this order.",
	nothing: "Choose at least one place to refund.",
	"bad places":
		"One of those places was refunded already. Reload the page and try again.",
	"whole team": "A team ticket is refunded whole: choose every place.",
	balance:
		"This event's balance can't cover it. Cancel the withdrawal waiting for it, or refund less.",
	"bad key": "Reload the page and try again.",
	"not failed": "That refund isn't waiting to be retried.",
	"too many": "That refund has been retried too often. Contact us.",
};

function refusal(error: unknown): string | null {
	const text = error instanceof Error ? error.message : String(error);
	const match = /refund: ([a-z ]+)/.exec(text);
	return match ? (REFUSALS[match[1] ?? ""] ?? null) : null;
}

const SENT: Record<RefundState, string> = {
	pending:
		"Refund sent to Cashfree. It usually reaches the guest in 5 to 7 working days.",
	succeeded: "Refunded: Cashfree has paid it back.",
	settled: "Refund recorded.",
	failed:
		"Cashfree refused the refund. Its places stay cancelled and the money stays set aside: retry it from Transactions.",
	retry:
		"Refund recorded. Cashfree couldn't be reached just now: it's sent automatically shortly.",
};

/** An order's places, to choose from. Null when it isn't this person's to see. */
export async function refundOptions(
	eventId: string,
	orderId: string,
): Promise<RefundOptions | null> {
	if (
		!recordId.safeParse(eventId).success ||
		!recordId.safeParse(orderId).success
	)
		return null;
	const user = await actingUser();
	return asUser(user, async (tx) => {
		const order = await tx.order.findFirst({
			where: { id: orderId, eventId, status: "paid" },
			select: {
				purchaserName: true,
				team: true,
				feePaidBy: true,
				quantity: true,
				refundedPlaces: true,
				totalMinor: true,
				gatewayFeeMinor: true,
				platformFeeMinor: true,
				organizerShareMinor: true,
				paidAt: true,
			},
		});
		if (!order) return null;
		const places = await tx.$queryRaw<
			{
				seat: number;
				attendee_name: string;
				attendee_email: string;
				status: string;
				refund_id: string | null;
			}[]
		>`SELECT seat, attendee_name, attendee_email, status, refund_id::text
			FROM app.order_places(${orderId}::uuid) ORDER BY seat`;
		const sixMonths = new Date();
		sixMonths.setMonth(sixMonths.getMonth() - 6);
		return {
			orderId,
			buyer: order.purchaserName,
			team: order.team !== null,
			places: places.map((p) => ({
				seat: p.seat,
				name: p.attendee_name,
				email: p.attendee_email,
				status: p.status,
				refunded: p.refund_id !== null,
			})),
			feePaidBy: order.feePaidBy === "organizer" ? "organizer" : "guest",
			quantity: order.quantity,
			refundedPlaces: order.refundedPlaces,
			totalMinor: order.totalMinor.toString(),
			gatewayFeeMinor: order.gatewayFeeMinor.toString(),
			platformFeeMinor: order.platformFeeMinor.toString(),
			organizerShareMinor: order.organizerShareMinor.toString(),
			tooOld: order.paidAt !== null && order.paidAt < sixMonths,
		};
	});
}

function text(form: FormData, name: string): string {
	const value = form.get(name);
	return typeof value === "string" ? value : "";
}

/**
 * Refunds the chosen places of an order: in one transaction they're
 * cancelled and the refund is booked; then Cashfree is asked. Needs the
 * second step, recently (a money action).
 */
export async function requestRefund(
	target: { slug: string; eventId: string; orderId: string },
	_previous: RefundResult,
	form: FormData,
): Promise<RefundResult> {
	const page = `/dashboard/${encodeURIComponent(target.slug)}/finance`;
	const user = await sensitiveAction(page);
	const key = text(form, "key");
	const kind = text(form, "kind") as RefundKind;
	const seats = form
		.getAll("seat")
		.map((s) => Number(s))
		.filter((s) => Number.isInteger(s) && s >= 1 && s <= 1000);
	if (!KEY_PATTERN.test(key) || !recordId.safeParse(target.orderId).success)
		return { ok: false, message: "Reload the page and try again." };
	if (kind !== "full" && kind !== "price")
		return { ok: false, message: "Choose what to refund." };
	if (seats.length === 0)
		return { ok: false, message: "Choose at least one place to refund." };

	const slow = await limited("refund.request", { user: user.id });
	if (slow) return { ok: false, message: slow.message };

	let refundId: string;
	try {
		refundId = await asUser(user, async (tx) => {
			const [made] = await tx.$queryRaw<{ id: string }[]>`
				SELECT app.request_refund(${target.orderId}::uuid, ${`refund-${key}`},
					${seats}::smallint[], ${kind})::text AS id`;
			if (!made) throw new Error("refund: not allowed");
			return made.id;
		});
	} catch (error) {
		const message = refusal(error);
		if (message) return { ok: false, message };
		throw error;
	}

	// Places were freed: counts change and the waiting list moves.
	after(async () => {
		await forget(`places:${target.eventId}`);
		await runWaitlist(target.eventId);
	});
	const state = await sendRefund(refundId).catch(() => "retry" as const);
	tellBuyer(state);
	revalidatePath(page);
	return { ok: state !== "failed", message: SENT[state] };
}

/**
 * Once Cashfree has the refund, the buyer is emailed, after the answer so
 * the page isn't kept waiting. Missed here, the sweep sends it.
 */
function tellBuyer(state: RefundState) {
	if (state === "pending" || state === "succeeded")
		after(() =>
			sendRefundNotices().then(
				() => undefined,
				() => undefined,
			),
		);
}

/** Sends a refund Cashfree refused again, as a new attempt. */
export async function retryRefund(
	target: { slug: string; refundId: string },
	_previous: RefundResult,
	_form: FormData,
): Promise<RefundResult> {
	const page = `/dashboard/${encodeURIComponent(target.slug)}/finance`;
	const user = await sensitiveAction(page);
	if (!recordId.safeParse(target.refundId).success)
		return { ok: false, message: "Reload the page and try again." };
	const slow = await limited("refund.request", { user: user.id });
	if (slow) return { ok: false, message: slow.message };
	try {
		await asUser(
			user,
			(tx) => tx.$queryRaw`SELECT app.retry_refund(${target.refundId}::uuid)`,
		);
	} catch (error) {
		const message = refusal(error);
		if (message) return { ok: false, message };
		throw error;
	}
	const state = await sendRefund(target.refundId).catch(() => "retry" as const);
	tellBuyer(state);
	revalidatePath(page);
	return { ok: state !== "failed", message: SENT[state] };
}
