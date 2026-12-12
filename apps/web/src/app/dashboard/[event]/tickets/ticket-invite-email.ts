import "server-only";
import { escapeHtml } from "@/lib/text";

/**
 * The email inviting one person to an invite-only ticket: what it is for,
 * and their own link, which only their email can use, once.
 *
 * Styled inline, in the colours of design-spec.md written out, as the
 * team invitation is (an email can't read our tokens).
 */

export type TicketInviteEmail = {
	eventTitle: string;
	ticketName: string;
	/** "Sat, 12 Dec, 10:00 AM", or null when the event has no date yet. */
	when: string | null;
	email: string;
	/** Their own link: the event page with the ticket open. */
	url: string;
};

const INK = "#1B1A18";
const PAPER = "#F7F6F2";
const SURFACE = "#FEFDFC";
const STAMP = "#1F7A4D";
const PERFORATION = "#DAD6CC";
/** muted: 65% ink over paper, worked out, since email has no color-mix(). */
const MUTED = "#686764";

export function ticketInviteSubject(p: TicketInviteEmail): string {
	return `You're invited to ${p.eventTitle}`;
}

export function ticketInviteText(p: TicketInviteEmail): string {
	return [
		`You're invited to ${p.eventTitle}${p.when ? `, ${p.when}` : ""}.`,
		`Your invitation is for the ${p.ticketName} ticket.`,
		"",
		`Register here, with ${p.email}:`,
		p.url,
		"",
		"This link is yours: it works once, for this email only.",
	].join("\n");
}

export function ticketInviteHtml(p: TicketInviteEmail): string {
	const e = escapeHtml;
	return `<!doctype html>
<html lang="en"><body style="margin:0;padding:24px 12px;background:${PAPER};font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:${INK}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:440px;background:${SURFACE};border:1px solid ${PERFORATION};border-radius:18px">
<tr><td style="padding:24px 24px 8px">
<p style="margin:0 0 4px;color:${STAMP};font-size:13px;font-weight:600">You're invited</p>
<h1 style="margin:0 0 8px;font-size:22px;line-height:1.25">${e(p.eventTitle)}</h1>
<p style="margin:0;font-size:15px;line-height:1.5">${p.when ? `${e(p.when)}. ` : ""}Your invitation is for the ${e(p.ticketName)} ticket.</p>
</td></tr>
<tr><td style="padding:16px 24px 8px">
<a href="${e(p.url)}" style="display:inline-block;padding:12px 20px;border-radius:12px;background:${STAMP};color:${PAPER};font-size:15px;font-weight:600;text-decoration:none">Register</a>
</td></tr>
<tr><td style="padding:8px 24px 24px">
<p style="margin:0;color:${MUTED};font-size:13px">This link is yours: it works once, for ${e(p.email)} only.</p>
</td></tr>
</table>
</td></tr></table>
</body></html>`;
}
