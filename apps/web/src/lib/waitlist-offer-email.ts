import "server-only";
import { escapeHtml } from "@/lib/text";

/**
 * The email offering someone on a waiting list a place: which ticket, until
 * when it's held for them, and the link to their ticket page, where they
 * claim it (free) or pay for it. Also the email to a guest whose application
 * was accepted on a paid ticket: the same offer, worded as an acceptance.
 *
 * Styled inline, in the colours of design-spec.md written out, as the
 * ticket invitation is (an email can't read our tokens).
 */

export type WaitlistOfferEmail = {
	eventTitle: string;
	ticketName: string;
	/** "Sat, 12 Dec, 10:00 AM", or null when the event has no date yet. */
	when: string | null;
	/** Until when the place is held, on the event's clock. */
	until: string;
	/** "₹500 + fee", or null for a free ticket. */
	price: string | null;
	/** Their ticket page. */
	url: string;
	/** Accepted by the team (Needs approval) rather than from a waiting list. */
	accepted?: boolean;
};

const INK = "#1B1A18";
const PAPER = "#F7F6F2";
const SURFACE = "#FEFDFC";
const STAMP = "#1F7A4D";
const PERFORATION = "#DAD6CC";
/** muted: 65% ink over paper, worked out, since email has no color-mix(). */
const MUTED = "#686764";

export function offerSubject(p: WaitlistOfferEmail): string {
	return p.accepted
		? `You're accepted: ${p.eventTitle}`
		: `A place opened up: ${p.eventTitle}`;
}

/** What happens if the offer isn't taken in time. */
function lapseLine(p: WaitlistOfferEmail): string {
	return p.accepted
		? "If you don't pay by then, the place is freed for someone else."
		: "If you don't by then, it goes to the next person waiting.";
}

export function offerText(p: WaitlistOfferEmail): string {
	return [
		p.accepted
			? `Your application for ${p.eventTitle}${p.when ? `, ${p.when}` : ""} was accepted.`
			: `A place for ${p.eventTitle}${p.when ? `, ${p.when}` : ""} is yours if you want it.`,
		`It's the ${p.ticketName} ticket${p.price ? `, ${p.price}` : ""}.`,
		"",
		`It's held for you until ${p.until}. ${p.price ? "Pay for it" : "Claim it"} here:`,
		p.url,
		"",
		lapseLine(p),
	].join("\n");
}

export function offerHtml(p: WaitlistOfferEmail): string {
	const e = escapeHtml;
	return `<!doctype html>
<html lang="en"><body style="margin:0;padding:24px 12px;background:${PAPER};font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:${INK}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:440px;background:${SURFACE};border:1px solid ${PERFORATION};border-radius:18px">
<tr><td style="padding:24px 24px 8px">
<p style="margin:0 0 4px;color:${STAMP};font-size:13px;font-weight:600">${p.accepted ? "You're accepted" : "A place opened up"}</p>
<h1 style="margin:0 0 8px;font-size:22px;line-height:1.25">${e(p.eventTitle)}</h1>
<p style="margin:0;font-size:15px;line-height:1.5">${p.when ? `${e(p.when)}. ` : ""}The ${e(p.ticketName)} ticket${p.price ? `, ${e(p.price)}` : ""}, held for you until <strong>${e(p.until)}</strong>.</p>
</td></tr>
<tr><td style="padding:16px 24px 8px">
<a href="${e(p.url)}" style="display:inline-block;padding:12px 20px;border-radius:12px;background:${STAMP};color:${PAPER};font-size:15px;font-weight:600;text-decoration:none">${p.price ? "Pay for your place" : "Claim your place"}</a>
</td></tr>
<tr><td style="padding:8px 24px 24px">
<p style="margin:0;color:${MUTED};font-size:13px">${e(lapseLine(p))}</p>
</td></tr>
</table>
</td></tr></table>
</body></html>`;
}
