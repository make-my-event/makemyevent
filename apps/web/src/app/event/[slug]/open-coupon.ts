import "server-only";
import { cleanCouponCode } from "@makemyevent/core";
import { asVisitor } from "@/lib/db";
import { limited } from "@/lib/rate-limit";

/**
 * What a discount code, typed or from a ?code= link, takes off each paid
 * ticket on the event page: the database answers only for a code that is on,
 * started, not ended and not used up (app.coupon_preview). Tries are counted
 * per network, since a code is short enough to guess at speed.
 *
 * Only what to show: checkout checks the code again, under the event's lock
 * (app.check_coupon), and charges its own sums.
 */

export type OpenedCoupon = {
	/** As the organizer wrote it. */
	code: string;
	/** Each ticket it covers: its price with the code, in paise, as text. */
	prices: Record<string, string>;
};

export async function openCoupon(
	eventId: string,
	typed: string,
): Promise<OpenedCoupon | null> {
	const code = cleanCouponCode(typed);
	if (code.length < 3 || code.length > 30) return null;
	const slow = await limited("event.invite_check", {});
	if (slow) return null;
	const rows = await asVisitor(
		(tx) =>
			tx.$queryRaw<{ code: string; ticket_id: string; price_minor: bigint }[]>`
			SELECT code, ticket_id::text, price_minor
			  FROM app.coupon_preview(${eventId}::uuid, ${code})`,
	);
	const first = rows[0];
	if (!first) return null;
	return {
		code: first.code,
		prices: Object.fromEntries(
			rows.map((r) => [r.ticket_id, r.price_minor.toString()]),
		),
	};
}
