import { formatRupees } from "@makemyevent/core/fees";
import { escapeHtml } from "./text.ts";

/**
 * The email telling a buyer their refund is on its way, sent once Cashfree
 * has taken it (lib/refunds.ts), as Luma emails a guest on every refund.
 * One email per refund, not another when the money lands: the bank shows
 * that.
 *
 * Says why, by the refund's reason: the organisers refunded it; it paid
 * for a place that had just gone; or the event was cancelled. Then which
 * places it covers, that their passes no longer work, and when the money
 * arrives. Replies go to the event's host.
 *
 * Pure, so it is tested (refund-email.test.ts). Styled inline, in
 * design-spec.md's colours written out, like the other emails: an email
 * can't read our tokens.
 */

export type RefundEmail = {
	reason: "organizer" | "no_place" | "event_cancelled";
	eventTitle: string;
	/** "Sat, Dec 12, 2026, 10:00 AM", or null with no date yet. */
	when: string | null;
	purchaserName: string;
	amountMinor: bigint;
	/** The guest each refunded place was for, in seat order. */
	guests: string[];
	/** Every place of the order is refunded now. */
	whole: boolean;
};

const INK = "#1B1A18";
const PAPER = "#F7F6F2";
const SURFACE = "#FEFDFC";
const STAMP = "#1F7A4D";
const PERFORATION = "#DAD6CC";
/** muted: 65% ink over paper, worked out, since email has no color-mix(). */
const MUTED = "#686764";

export function refundSubject(p: RefundEmail): string {
	switch (p.reason) {
		case "event_cancelled":
			return `Cancelled and refunded: ${p.eventTitle}`;
		case "no_place":
			return `Refunded: ${p.eventTitle} was full`;
		default:
			return `Refund on its way: ${p.eventTitle}`;
	}
}

function lead(p: RefundEmail): string {
	const amount = formatRupees(p.amountMinor);
	switch (p.reason) {
		case "event_cancelled":
			return p.when
				? `${p.eventTitle}, planned for ${p.when}, has been cancelled by its organisers, so everything you paid is being refunded: ${amount}.`
				: `${p.eventTitle} has been cancelled by its organisers, so everything you paid is being refunded: ${amount}.`;
		case "no_place":
			return `Your payment for ${p.eventTitle} went through just as its last places were taken, so you didn't get one. Everything you paid is being refunded: ${amount}.`;
		default:
			return `The organisers of ${p.eventTitle} have refunded ${amount} to you.`;
	}
}

/** Which places, and that their passes are done; nothing with no place. */
function places(p: RefundEmail): string[] {
	if (p.reason === "no_place" || p.guests.length === 0) return [];
	const many = p.guests.length > 1;
	const lines = [
		`${many ? "Places" : "Place"} refunded: ${p.guests.join(", ")}.`,
		many
			? "Those passes won't be accepted at the door."
			: "That pass won't be accepted at the door.",
	];
	if (!p.whole)
		lines.push("Your other places on this booking stay as they are.");
	return lines;
}

const TIMING =
	"It goes back to the card, UPI or bank account you paid with, usually within 5 to 7 working days.";
const REPLY = "Questions? Reply to this email to reach the organisers.";

function first(name: string): string {
	return name.trim().split(/\s+/)[0] || name;
}

export function refundText(p: RefundEmail): string {
	return [
		`Hi ${first(p.purchaserName)},`,
		"",
		lead(p),
		...places(p),
		"",
		TIMING,
		"",
		REPLY,
	].join("\n");
}

export function refundHtml(p: RefundEmail): string {
	const e = escapeHtml;
	const placeLines = places(p)
		.map(
			(line) =>
				`<p style="margin:0 0 4px;font-size:14px;line-height:1.5">${e(line)}</p>`,
		)
		.join("");
	return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0;padding:20px 12px;background:${PAPER};font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:${INK}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:400px;background:${SURFACE};border:1px solid ${PERFORATION};border-radius:14px">
<tr><td style="padding:18px 20px 0;font-size:16px;font-weight:700;color:${INK}">MakeMyEvent</td></tr>
<tr><td style="padding:18px 20px 4px">
<p style="margin:0 0 4px;color:${STAMP};font-size:14px;font-weight:600">${p.reason === "event_cancelled" ? "Event cancelled · refund on its way" : "Refund on its way"}</p>
<h1 style="margin:0 0 10px;font-size:24px;line-height:1.2">${e(formatRupees(p.amountMinor))}</h1>
<p style="margin:0 0 8px;font-size:14px;line-height:1.5">Hi ${e(first(p.purchaserName))}, ${e(lead(p))}</p>
${placeLines}
</td></tr>
<tr><td style="padding:12px 20px 20px"><div style="border-top:1px dashed ${PERFORATION};padding-top:12px">
<p style="margin:0;font-size:14px;line-height:1.5">${e(TIMING)}</p>
<p style="margin:12px 0 0;color:${MUTED};font-size:12px;line-height:1.5">${e(REPLY)}</p>
</div></td></tr>
</table>
</td></tr></table>
</body></html>`;
}
