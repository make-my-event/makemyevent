import "server-only";
import { escapeHtml } from "@/lib/text";

/**
 * Emails about one guest's place ending:
 *
 *   byTeam    to the guest, when the team cancels it (Luma's default),
 *             with the team's message if they wrote one;
 *   bySelf    to the guest, confirming they cancelled it (Eventbrite's);
 *   hostNote  to the host, that a guest cancelled (Eventbrite's).
 *
 * Styled inline, in the colours of design-spec.md written out, as the other
 * emails are (an email can't read our tokens). Replies go to the host.
 */

export type GuestCancelEmail = {
	eventTitle: string;
	ticketName: string;
	/** "Sat, Dec 12, 2026, 10:00 AM", or null with no date yet. */
	when: string | null;
	guestName: string;
	guestEmail: string;
	/** Left the waiting list, rather than gave up a place. */
	wasWaiting: boolean;
	/** The team's own words, for byTeam; null for none. */
	message: string | null;
};

const INK = "#1B1A18";
const PAPER = "#F7F6F2";
const SURFACE = "#FEFDFC";
const STAMP = "#1F7A4D";
const PERFORATION = "#DAD6CC";
/** muted: 65% ink over paper, worked out, since email has no color-mix(). */
const MUTED = "#686764";

const what = (p: GuestCancelEmail) =>
	p.wasWaiting ? "waiting-list place" : "registration";

function frame(kicker: string, title: string, body: string, foot: string) {
	return `<!doctype html>
<html lang="en"><body style="margin:0;padding:24px 12px;background:${PAPER};font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:${INK}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:440px;background:${SURFACE};border:1px solid ${PERFORATION};border-radius:18px">
<tr><td style="padding:24px 24px 8px">
<p style="margin:0 0 4px;color:${STAMP};font-size:13px;font-weight:600">${kicker}</p>
<h1 style="margin:0 0 8px;font-size:22px;line-height:1.25">${title}</h1>
${body}
</td></tr>
<tr><td style="padding:8px 24px 24px">
<p style="margin:0;color:${MUTED};font-size:13px;line-height:1.5">${foot}</p>
</td></tr>
</table>
</td></tr></table>
</body></html>`;
}

const para = (html: string) =>
	`<p style="margin:0 0 8px;font-size:15px;line-height:1.5">${html}</p>`;

// --- By the team -----------------------------------------------------------

export function byTeamSubject(p: GuestCancelEmail): string {
	return `Your ${what(p)} for ${p.eventTitle} was cancelled`;
}

export function byTeamText(p: GuestCancelEmail): string {
	return [
		`Hi ${p.guestName},`,
		"",
		`The organizer of ${p.eventTitle}${p.when ? ` (${p.when})` : ""} cancelled your ${what(p)} for the ${p.ticketName} ticket.${p.wasWaiting ? "" : " Your pass no longer works."}`,
		...(p.message ? ["", "Their message:", p.message] : []),
		"",
		"Reply to this email to reach the organizer.",
	].join("\n");
}

export function byTeamHtml(p: GuestCancelEmail): string {
	const e = escapeHtml;
	return frame(
		"Registration cancelled",
		e(p.eventTitle),
		para(
			`${p.when ? `${e(p.when)}. ` : ""}The organizer cancelled your ${what(p)} for the ${e(p.ticketName)} ticket.${p.wasWaiting ? "" : " Your pass no longer works."}`,
		) +
			(p.message
				? `<p style="margin:12px 0 0;padding:12px;border-left:3px solid ${PERFORATION};font-size:15px;line-height:1.5;white-space:pre-line">${e(p.message)}</p>`
				: ""),
		"Reply to this email to reach the organizer.",
	);
}

// --- By the guest ----------------------------------------------------------

export function bySelfSubject(p: GuestCancelEmail): string {
	return p.wasWaiting
		? `You left the waiting list for ${p.eventTitle}`
		: `You cancelled your place at ${p.eventTitle}`;
}

export function bySelfText(p: GuestCancelEmail): string {
	return [
		`Hi ${p.guestName},`,
		"",
		p.wasWaiting
			? `You left the waiting list for the ${p.ticketName} ticket at ${p.eventTitle}${p.when ? ` (${p.when})` : ""}.`
			: `You cancelled your ${p.ticketName} place at ${p.eventTitle}${p.when ? ` (${p.when})` : ""}. Your pass no longer works.`,
		"",
		"Changed your mind? Register again on the event page while places are open.",
	].join("\n");
}

export function bySelfHtml(p: GuestCancelEmail): string {
	const e = escapeHtml;
	return frame(
		p.wasWaiting ? "You left the waiting list" : "Place cancelled",
		e(p.eventTitle),
		para(
			p.wasWaiting
				? `${p.when ? `${e(p.when)}. ` : ""}You left the waiting list for the ${e(p.ticketName)} ticket.`
				: `${p.when ? `${e(p.when)}. ` : ""}You cancelled your ${e(p.ticketName)} place. Your pass no longer works.`,
		),
		"Changed your mind? Register again on the event page while places are open.",
	);
}

// --- To the host -----------------------------------------------------------

export function hostNoteSubject(p: GuestCancelEmail): string {
	return p.wasWaiting
		? `${p.guestName} left the waiting list for ${p.eventTitle}`
		: `${p.guestName} cancelled their place at ${p.eventTitle}`;
}

export function hostNoteText(p: GuestCancelEmail): string {
	return [
		p.wasWaiting
			? `${p.guestName} (${p.guestEmail}) left the waiting list for the ${p.ticketName} ticket.`
			: `${p.guestName} (${p.guestEmail}) cancelled their ${p.ticketName} place. It's free again, and goes to the waiting list first if the ticket has one.`,
		"",
		"You can restore it from Guests.",
	].join("\n");
}

export function hostNoteHtml(p: GuestCancelEmail): string {
	const e = escapeHtml;
	return frame(
		p.wasWaiting ? "Left the waiting list" : "A guest cancelled",
		e(p.eventTitle),
		para(
			p.wasWaiting
				? `${e(p.guestName)} (${e(p.guestEmail)}) left the waiting list for the ${e(p.ticketName)} ticket.`
				: `${e(p.guestName)} (${e(p.guestEmail)}) cancelled their ${e(p.ticketName)} place. It's free again, and goes to the waiting list first if the ticket has one.`,
		),
		"You can restore it from Guests.",
	);
}
