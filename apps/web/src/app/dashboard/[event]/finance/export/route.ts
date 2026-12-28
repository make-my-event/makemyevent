import { csvLine, formatRupees, paymentMethodLabel } from "@makemyevent/core";
import { BULK_LIMITS } from "@makemyevent/db";
import { asUser } from "@/lib/db";
import { limited } from "@/lib/rate-limit";
import { loadManagedEvent } from "../../load-event";
import { exactTime } from "../../overview/time-ago";
import {
	type Cursor,
	TRANSACTION_ORDER,
	TRANSACTION_SELECT,
	type Transaction,
	transactionWhere,
} from "../finance-data";

/** Seconds this route may run: BULK_LIMITS and room to send the file. */
export const maxDuration = 60;

/** Far beyond any event; one export never reads more. */
const EXPORT_LIMIT = 50_000;
const CHUNK = 1000;

/** Rupees as a plain number a spreadsheet can add: 50000n → "500.00". */
function amount(minor: bigint): string {
	const sign = minor < 0n ? "-" : "";
	const abs = minor < 0n ? -minor : minor;
	return `${sign}${abs / 100n}.${(abs % 100n).toString().padStart(2, "0")}`;
}

/**
 * The event's paid orders as CSV, one row each, newest first: what the
 * guest paid, the fees, the organizer's share, and Cashfree's payment ID to
 * match against a bank statement. Behind the Finance gate (finance access,
 * not only a role on the event); the orders policy holds to the same rule.
 * Every export is written to the audit log in the transaction that reads it.
 *
 * Amounts are plain numbers in rupees so a spreadsheet can total them;
 * cells a spreadsheet would run as a formula are written as text (csvLine).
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

	const body = await asUser(
		event.viewer,
		async (tx) => {
			let csv = `﻿${csvLine([
				"Paid at",
				"Order ID",
				"Cashfree payment ID",
				"Paid by",
				"Buyer",
				"Email",
				"Ticket",
				"Quantity",
				"Price each (INR)",
				"Discount code",
				"Price before code (INR)",
				"Guest paid (INR)",
				"Gateway fee (INR)",
				"Platform fee (INR)",
				"Fee paid by",
				"Your share (INR)",
				"Status",
				"Refunded to guest (INR)",
				"Refund from you (INR)",
				"Settled at",
			])}`;
			let count = 0;
			let after: Cursor | null = null;
			while (count < EXPORT_LIMIT) {
				const rows: Transaction[] = await tx.order.findMany({
					where: transactionWhere(event.id, after),
					orderBy: [...TRANSACTION_ORDER],
					take: CHUNK,
					select: TRANSACTION_SELECT,
				});
				for (const o of rows) {
					const noPlace = o.status === "paid_no_place";
					csv += csvLine([
						exactTime(o.paidAt ?? o.createdAt, event.timeZone),
						o.id,
						o.cfPaymentId ?? "",
						paymentMethodLabel(o.paymentMethod) ?? "",
						o.purchaserName,
						o.purchaserEmail,
						o.ticketType.name,
						String(o.quantity),
						amount(o.priceMinor),
						o.couponCode ?? "",
						o.listPriceMinor === null ? "" : amount(o.listPriceMinor),
						amount(o.totalMinor),
						amount(o.gatewayFeeMinor),
						amount(o.platformFeeMinor),
						o.feePaidBy === "guest" ? "Guest" : "You",
						noPlace ? "0.00" : amount(o.organizerShareMinor),
						noPlace
							? o.refundedMinor >= o.totalMinor
								? "Refunded (no place)"
								: `To be refunded (${formatRupees(o.totalMinor)})`
							: o.refundedPlaces >= o.quantity
								? "Refunded"
								: o.refundedPlaces > 0
									? `${o.refundedPlaces} of ${o.quantity} refunded`
									: o.totalMinor === 0n
										? "Free with code"
										: "Paid",
						amount(o.refundedMinor),
						noPlace ? "0.00" : amount(o.refundedOrganizerMinor),
						o.settledAt ? exactTime(o.settledAt, event.timeZone) : "Processing",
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
					action: "finance.export",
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
			"Content-Disposition": `attachment; filename="${slug}-transactions-${date}.csv"`,
			"Cache-Control": "no-store",
		},
	});
}
