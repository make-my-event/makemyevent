import "server-only";
import { escapeHtml } from "@/lib/text";

/**
 * The email telling an organization's owner and admins that an event wants
 * it as a co-host: who asked, for which event, and the one thing to do,
 * which is to answer on the organization's Overview. Styled inline in the
 * colours of design-spec.md written out, as the team invitation is.
 */

export type CohostInviteEmail = {
	inviterName: string;
	eventTitle: string;
	orgName: string;
	/** The organization's Overview, through sign-in. */
	url: string;
};

const INK = "#1B1A18";
const PAPER = "#F7F6F2";
const SURFACE = "#FEFDFC";
const STAMP = "#1F7A4D";
const PERFORATION = "#DAD6CC";
/** muted: 65% ink over paper, worked out, since email has no color-mix(). */
const MUTED = "#686764";

export function cohostInviteSubject(p: CohostInviteEmail): string {
	return `${p.inviterName} invited ${p.orgName} to co-host ${p.eventTitle}`;
}

export function cohostInviteText(p: CohostInviteEmail): string {
	return [
		`${p.inviterName} invited ${p.orgName} to co-host ${p.eventTitle}.`,
		`Once accepted, ${p.orgName} is named under Hosted by on the event page, and the event is listed on ${p.orgName}’s page. It gets no access to the event’s dashboard or money.`,
		"",
		"Accept or decline here:",
		p.url,
		"",
		"Not expecting this? Ignore it, or decline: nothing shows until someone accepts.",
	].join("\n");
}

export function cohostInviteHtml(p: CohostInviteEmail): string {
	const e = escapeHtml;
	return `<!doctype html>
<html lang="en"><body style="margin:0;padding:24px 12px;background:${PAPER};font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:${INK}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:440px;background:${SURFACE};border:1px solid ${PERFORATION};border-radius:18px">
<tr><td style="padding:24px 24px 8px">
<p style="margin:0 0 4px;color:${STAMP};font-size:13px;font-weight:600">Co-host request</p>
<h1 style="margin:0 0 8px;font-size:22px;line-height:1.25">${e(p.eventTitle)}</h1>
<p style="margin:0;font-size:15px;line-height:1.5">${e(p.inviterName)} invited ${e(p.orgName)} to co-host. Once accepted, ${e(p.orgName)} is named under Hosted by and the event is listed on its page. No dashboard or money access.</p>
</td></tr>
<tr><td style="padding:16px 24px 8px">
<a href="${e(p.url)}" style="display:inline-block;padding:12px 20px;border-radius:12px;background:${STAMP};color:${PAPER};font-size:15px;font-weight:600;text-decoration:none">Review the request</a>
</td></tr>
<tr><td style="padding:8px 24px 24px">
<p style="margin:0;color:${MUTED};font-size:13px">Not expecting this? Ignore it, or decline: nothing shows until someone accepts.</p>
</td></tr>
</table>
</td></tr></table>
</body></html>`;
}
