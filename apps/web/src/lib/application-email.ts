import { escapeHtml } from "./text.ts";

/**
 * Emails about an application for a ticket that needs the host's approval
 * (scratch/approval-plan.md), each with the link to the guest's own page,
 * where they see where it stands:
 *
 *   received     sent on applying: it's with the host;
 *   resubmitted  sent on changing their answers and applying again;
 *   reminder     someone applied again with an email already waiting;
 *   rejected     the host's decision: the reason, if one was given, and
 *                whether they can change their answers and apply again.
 *
 * Being accepted is the pass email (free) or the offer email worded as an
 * acceptance (paid, waitlist-offer-email.ts).
 *
 * Styled inline, in the colours of design-spec.md written out, as the other
 * emails are (an email can't read our tokens).
 */

export type ApplicationEmail = {
	kind: "received" | "resubmitted" | "reminder" | "rejected";
	eventTitle: string;
	ticketName: string;
	/** "Sat, 12 Dec, 10:00 AM", or null when the event has no date yet. */
	when: string | null;
	/** Their page: where the application stands. */
	url: string;
	/** A paid ticket: paid for once accepted. */
	payLater?: boolean;
	/** rejected: the host's reason, or null for none. */
	reason?: string | null;
	/** rejected: they may change their answers and apply again. */
	resubmit?: boolean;
};

const INK = "#1B1A18";
const PAPER = "#F7F6F2";
const SURFACE = "#FEFDFC";
const STAMP = "#1F7A4D";
const PERFORATION = "#DAD6CC";
/** muted: 65% ink over paper, worked out, since email has no color-mix(). */
const MUTED = "#686764";

export function applicationSubject(p: ApplicationEmail): string {
	switch (p.kind) {
		case "received":
			return `Application received: ${p.eventTitle}`;
		case "resubmitted":
			return `Application sent again: ${p.eventTitle}`;
		case "reminder":
			return `Your application for ${p.eventTitle}`;
		case "rejected":
			return `Your application for ${p.eventTitle} wasn't accepted`;
	}
}

function kicker(p: ApplicationEmail): string {
	switch (p.kind) {
		case "received":
			return "Application received";
		case "resubmitted":
			return "Application sent again";
		case "reminder":
			return "Still with the host";
		case "rejected":
			return "Not accepted";
	}
}

/** The main sentence, without the event's name (the heading has it). */
function lead(p: ApplicationEmail): string {
	const ticket = `the ${p.ticketName} ticket`;
	switch (p.kind) {
		case "received":
			return `Your application for ${ticket} is with the host. They'll accept or reject it, and we'll email you when they do.`;
		case "resubmitted":
			return `Your changed answers for ${ticket} are with the host again. We'll email you when they decide.`;
		case "reminder":
			return `You've already applied for ${ticket}, and the host hasn't decided yet. We'll email you when they do.`;
		case "rejected":
			return `The host didn't accept your application for ${ticket}.`;
	}
}

/** What comes next, under the main sentence; null for nothing. */
function next(p: ApplicationEmail): string | null {
	if (p.kind === "rejected")
		return p.resubmit
			? "They've let you change your answers and apply again, from your page."
			: null;
	return p.payLater
		? "If you're accepted, you'll get a link to pay for your place."
		: "If you're accepted, your pass comes by email.";
}

function button(p: ApplicationEmail): string {
	return p.kind === "rejected" && p.resubmit
		? "Change your answers"
		: "See your application";
}

const FOOT = "Keep this email: its link shows where your application stands.";

export function applicationText(p: ApplicationEmail): string {
	const lines = [`${p.eventTitle}${p.when ? `, ${p.when}` : ""}`, "", lead(p)];
	if (p.kind === "rejected" && p.reason)
		lines.push("", "Their reason:", p.reason);
	const then = next(p);
	if (then) lines.push("", then);
	lines.push("", `${button(p)}:`, p.url, "", FOOT);
	return lines.join("\n");
}

export function applicationHtml(p: ApplicationEmail): string {
	const e = escapeHtml;
	const then = next(p);
	return `<!doctype html>
<html lang="en"><body style="margin:0;padding:24px 12px;background:${PAPER};font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:${INK}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:440px;background:${SURFACE};border:1px solid ${PERFORATION};border-radius:18px">
<tr><td style="padding:24px 24px 8px">
<p style="margin:0 0 4px;color:${p.kind === "rejected" ? MUTED : STAMP};font-size:13px;font-weight:600">${e(kicker(p))}</p>
<h1 style="margin:0 0 8px;font-size:22px;line-height:1.25">${e(p.eventTitle)}</h1>
<p style="margin:0;font-size:15px;line-height:1.5">${p.when ? `${e(p.when)}. ` : ""}${e(lead(p))}</p>${
		p.kind === "rejected" && p.reason
			? `
<p style="margin:12px 0 0;padding:12px;border-left:3px solid ${PERFORATION};font-size:15px;line-height:1.5;white-space:pre-line">${e(p.reason)}</p>`
			: ""
	}${
		then
			? `
<p style="margin:12px 0 0;font-size:15px;line-height:1.5">${e(then)}</p>`
			: ""
	}
</td></tr>
<tr><td style="padding:16px 24px 8px">
<a href="${e(p.url)}" style="display:inline-block;padding:12px 20px;border-radius:12px;background:${STAMP};color:${PAPER};font-size:15px;font-weight:600;text-decoration:none">${e(button(p))}</a>
</td></tr>
<tr><td style="padding:8px 24px 24px">
<p style="margin:0;color:${MUTED};font-size:13px">${e(FOOT)}</p>
</td></tr>
</table>
</td></tr></table>
</body></html>`;
}
