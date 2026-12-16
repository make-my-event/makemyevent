import "server-only";
import { escapeHtml } from "@/lib/text";

/**
 * The email that tells a guest the event is cancelled: what, when, that
 * their pass no longer works, and whom to write to. A guest who paid is told
 * their money comes back by itself: cancelling refunds every paid booking
 * in full (lib/refunds.ts), and the buyer gets a refund email when Cashfree
 * takes it. A guest whose place is already refunded isn't sent this one:
 * their refund email says the event is cancelled.
 *
 * Styled inline, in design-spec.md's colours written out, like the pass
 * email (pass-email.ts): an email can't read our tokens.
 */

export type CancelEmail = {
	guestName: string;
	eventTitle: string;
	when: string | null;
	/** Whether this guest paid for their ticket. */
	paid: boolean;
	/** The owner's and admins' addresses, owner first. */
	contacts: string[];
};

const INK = "#1B1A18";
const PAPER = "#F7F6F2";
const SURFACE = "#FEFDFC";
const ALERT = "#C0432A";
const PERFORATION = "#DAD6CC";
/** muted: 65% ink over paper, worked out, since email has no color-mix(). */
const MUTED = "#686764";

export function cancelSubject(eventTitle: string): string {
	return `Cancelled: ${eventTitle}`;
}

function lead(p: CancelEmail): string {
	return p.when
		? `${p.eventTitle}, planned for ${p.when}, has been cancelled by its organisers.`
		: `${p.eventTitle} has been cancelled by its organisers.`;
}

/** For a paid ticket: the refund is automatic. */
const REFUND =
	"This ticket was paid for, so the payment is being refunded in full automatically. Whoever paid will get an email when it's on its way; there's nothing you need to do.";

const ASK = "Questions? Contact the organisers:";

export function cancelText(p: CancelEmail): string {
	return [
		`Hi ${p.guestName},`,
		"",
		lead(p),
		"Your pass won't be accepted at the door.",
		...(p.paid ? ["", REFUND] : []),
		"",
		ASK,
		...p.contacts.map((email) => `- ${email}`),
	].join("\n");
}

export function cancelHtml(p: CancelEmail): string {
	const e = escapeHtml;
	const first = p.guestName.trim().split(/\s+/)[0] || p.guestName;
	const contacts = p.contacts
		.map(
			(email) =>
				`<li style="margin:2px 0"><a href="mailto:${e(email)}" style="color:${INK};font-weight:600">${e(email)}</a></li>`,
		)
		.join("");
	return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0;padding:20px 12px;background:${PAPER};font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:${INK}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:400px;background:${SURFACE};border:1px solid ${PERFORATION};border-radius:14px">
<tr><td style="padding:18px 20px 0;font-size:16px;font-weight:700;color:${INK}">MakeMyEvent</td></tr>
<tr><td style="padding:18px 20px 4px">
<p style="margin:0 0 4px;color:${ALERT};font-size:14px;font-weight:600">Event cancelled</p>
<h1 style="margin:0 0 10px;font-size:24px;line-height:1.2">${e(p.eventTitle)}</h1>
<p style="margin:0 0 8px;font-size:14px;line-height:1.5">Hi ${e(first)}, ${e(lead(p))}</p>
<p style="margin:0;font-size:14px;line-height:1.5">Your pass won't be accepted at the door.</p>
${p.paid ? `<p style="margin:8px 0 0;font-size:14px;line-height:1.5">${e(REFUND)}</p>` : ""}
</td></tr>
<tr><td style="padding:12px 20px 20px"><div style="border-top:1px dashed ${PERFORATION};padding-top:12px">
<p style="margin:0 0 6px;font-size:14px;line-height:1.5">${e(ASK)}</p>
<ul style="margin:0;padding-left:18px;font-size:14px;line-height:1.5">${contacts}</ul>
<p style="margin:12px 0 0;color:${MUTED};font-size:12px;line-height:1.5">You can reply to this email to reach the event's owner.</p>
</div></td></tr>
</table>
</td></tr></table>
</body></html>`;
}
