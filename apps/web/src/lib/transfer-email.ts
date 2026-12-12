import "server-only";
import { escapeHtml } from "@/lib/text";

/**
 * Emails about a ticket passed from one guest to another (Luma's flow):
 *
 *   offer     to the new person: who sent it, for what, and their link to
 *             accept, which works until the event starts;
 *   accepted  to the old holder: it was accepted, and their pass is retired.
 *
 * Any money between them is theirs: both say so. Styled inline, in the
 * colours of design-spec.md written out, as the other emails are (an email
 * can't read our tokens).
 */

export type TransferEmail = {
	eventTitle: string;
	ticketName: string;
	/** "Sat, Dec 12, 2026, 10:00 AM", or null with no date yet. */
	when: string | null;
	fromName: string;
	toName: string;
	/** The accept link, for offer. */
	url?: string;
};

const INK = "#1B1A18";
const PAPER = "#F7F6F2";
const SURFACE = "#FEFDFC";
const STAMP = "#1F7A4D";
const PERFORATION = "#DAD6CC";
/** muted: 65% ink over paper, worked out, since email has no color-mix(). */
const MUTED = "#686764";

const MONEY =
	"Any payment between you is your own arrangement: the organizer and MakeMyEvent aren't part of it.";

function frame(
	kicker: string,
	title: string,
	body: string,
	button: { url: string; label: string } | null,
	foot: string,
) {
	const e = escapeHtml;
	return `<!doctype html>
<html lang="en"><body style="margin:0;padding:24px 12px;background:${PAPER};font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:${INK}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:440px;background:${SURFACE};border:1px solid ${PERFORATION};border-radius:18px">
<tr><td style="padding:24px 24px 8px">
<p style="margin:0 0 4px;color:${STAMP};font-size:13px;font-weight:600">${kicker}</p>
<h1 style="margin:0 0 8px;font-size:22px;line-height:1.25">${title}</h1>
${body}
</td></tr>
${
	button
		? `<tr><td style="padding:16px 24px 8px">
<a href="${e(button.url)}" style="display:inline-block;padding:12px 20px;border-radius:12px;background:${STAMP};color:${PAPER};font-size:15px;font-weight:600;text-decoration:none">${e(button.label)}</a>
</td></tr>`
		: ""
}
<tr><td style="padding:8px 24px 24px">
<p style="margin:0;color:${MUTED};font-size:13px;line-height:1.5">${foot}</p>
</td></tr>
</table>
</td></tr></table>
</body></html>`;
}

const para = (html: string) =>
	`<p style="margin:0 0 8px;font-size:15px;line-height:1.5">${html}</p>`;

// --- To the new person -----------------------------------------------------

export function offerSubject(p: TransferEmail): string {
	return `${p.fromName} sent you a ticket to ${p.eventTitle}`;
}

export function offerText(p: TransferEmail): string {
	return [
		`Hi ${p.toName},`,
		"",
		`${p.fromName} sent you their ${p.ticketName} ticket for ${p.eventTitle}${p.when ? ` (${p.when})` : ""}.`,
		"",
		"Accept it here, and answer the event's questions to get your own pass:",
		p.url ?? "",
		"",
		"It stays theirs until you accept, and the link works until the event starts.",
		MONEY,
		"Not expecting this? Ignore this email.",
	].join("\n");
}

export function offerHtml(p: TransferEmail): string {
	const e = escapeHtml;
	return frame(
		"A ticket for you",
		e(p.eventTitle),
		para(
			`${p.when ? `${e(p.when)}. ` : ""}${e(p.fromName)} sent you their ${e(p.ticketName)} ticket. Accept it, and answer the event's questions, to get your own pass.`,
		),
		p.url ? { url: p.url, label: "Accept ticket" } : null,
		`It stays theirs until you accept, and the link works until the event starts. ${MONEY} Not expecting this? Ignore this email.`,
	);
}

// --- To the old holder -----------------------------------------------------

export function acceptedSubject(p: TransferEmail): string {
	return `${p.toName} accepted your ticket to ${p.eventTitle}`;
}

export function acceptedText(p: TransferEmail): string {
	return [
		`Hi ${p.fromName},`,
		"",
		`${p.toName} accepted your ${p.ticketName} ticket for ${p.eventTitle}${p.when ? ` (${p.when})` : ""}. The place is theirs now, and your pass no longer works.`,
		"",
		MONEY,
	].join("\n");
}

export function acceptedHtml(p: TransferEmail): string {
	const e = escapeHtml;
	return frame(
		"Ticket transferred",
		e(p.eventTitle),
		para(
			`${p.when ? `${e(p.when)}. ` : ""}${e(p.toName)} accepted your ${e(p.ticketName)} ticket. The place is theirs now, and your pass no longer works.`,
		),
		null,
		MONEY,
	);
}
