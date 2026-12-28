import { attemptState, csvLine, paymentMethodLabel } from "@makemyevent/core";
import { BULK_LIMITS } from "@makemyevent/db";
import { asUser } from "@/lib/db";
import { limited } from "@/lib/rate-limit";
import { loadManagedEvent } from "../../../load-event";
import { exactTime } from "../../../overview/time-ago";
import {
	ATTEMPT_SELECT,
	type Attempt,
	attemptWhere,
	type Cursor,
	TRANSACTION_ORDER,
} from "../../finance-data";

/** The most checkouts one export holds; the rest wait for a narrower one. */
const EXPORT_LIMIT = 50_000;
const CHUNK = 1000;

function amount(minor: bigint): string {
	const sign = minor < 0n ? "-" : "";
	const abs = minor < 0n ? -minor : minor;
	return `${sign}${abs / 100n}.${(abs % 100n).toString().padStart(2, "0")}`;
}

/**
 * Every checkout on the event as CSV, paid or not, newest first. Behind
 * the Finance gate, rate limited with Finance's own export, and written to
 * the audit log in the transaction that reads it.
 */
export async function GET(
	_request: Request,
	{ params }: { params: Promise<{ event: string }> },
) {
	const { event: slug } = await params;
	const event = await loadManagedEvent(slug, "finance");
	const slow = await limited("finance.export", { user: event.viewer.id });
	if (slow)
		return new Response(slow.message, {
			status: 429,
			headers: {
				"Retry-After": String(slow.retryAfter),
				"Cache-Control": "no-store",
			},
		});

	const now = new Date();
	const body = await asUser(
		event.viewer,
		async (tx) => {
			let csv = `﻿${csvLine([
				"Started at",
				"Order ID",
				"Buyer",
				"Email",
				"Ticket",
				"Quantity",
				"Amount (INR)",
				"Discount code",
				"Outcome",
				"Paid by",
				"Paid at",
				"Cashfree payment ID",
			])}`;
			let count = 0;
			let after: Cursor | null = null;
			while (count < EXPORT_LIMIT) {
				const rows: Attempt[] = await tx.order.findMany({
					where: attemptWhere(event.id, after),
					orderBy: [...TRANSACTION_ORDER],
					take: CHUNK,
					select: ATTEMPT_SELECT,
				});
				for (const o of rows) {
					csv += csvLine([
						exactTime(o.createdAt, event.timeZone),
						o.id,
						o.purchaserName,
						o.purchaserEmail,
						o.ticketType.name,
						String(o.quantity),
						amount(o.totalMinor),
						o.couponCode ?? "",
						attemptState(o, now).label,
						paymentMethodLabel(o.paymentMethod) ?? "",
						o.paidAt ? exactTime(o.paidAt, event.timeZone) : "",
						o.cfPaymentId ?? "",
					]);
				}
				count += rows.length;
				const last = rows.at(-1);
				if (rows.length < CHUNK || !last) break;
				after = { at: last.createdAt, id: last.id };
			}
			await tx.auditLog.create({
				data: {
					eventId: event.id,
					action: "finance.attempts_export",
					details: { count },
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
			"Content-Disposition": `attachment; filename="${slug}-payment-attempts-${date}.csv"`,
			"Cache-Control": "no-store",
		},
	});
}
