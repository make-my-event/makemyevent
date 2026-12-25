import { escapeHtml } from "@/lib/text";

/**
 * A guest's certificate, emailed: a few words and one button to their
 * certificate page, where it is seen, downloaded and added to LinkedIn.
 * Nothing attached and no picture: a small email delivers better, and the
 * page always shows the certificate as it stands (revoked included).
 *
 * Styled inline, in the colours of design-spec.md written out, as the other
 * emails are (an email can't read our tokens). Replies go to the organizer.
 */

export type CertificateEmail = {
	guestName: string;
	certificateName: string;
	eventTitle: string;
	/** The organization, or the host. */
	issuer: string;
	url: string;
	/** A test, sent to the organizer. */
	test: boolean;
};

const INK = "#1B1A18";
const PAPER = "#F7F6F2";
const SURFACE = "#FEFDFC";
const STAMP = "#1F7A4D";
const PERFORATION = "#DAD6CC";
/** muted: 65% ink over paper, worked out, since email has no color-mix(). */
const MUTED = "#686764";

export function certificateSubject(p: CertificateEmail): string {
	return `${p.test ? "[Test] " : ""}Your ${p.certificateName} certificate · ${p.eventTitle}`;
}

export function certificateText(p: CertificateEmail): string {
	return [
		...(p.test ? ["This is a test. Only you received it.", ""] : []),
		`Hi ${p.guestName},`,
		"",
		`${p.issuer} issued you a ${p.certificateName} certificate for ${p.eventTitle}.`,
		"",
		`View, download or share it: ${p.url}`,
		"",
		"Reply to this email to reach the organizer.",
	].join("\n");
}

export function certificateHtml(p: CertificateEmail): string {
	const e = escapeHtml;
	return `<!doctype html>
<html lang="en"><body style="margin:0;padding:24px 12px;background:${PAPER};font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:${INK}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:440px;background:${SURFACE};border:1px solid ${PERFORATION};border-radius:18px">
<tr><td style="padding:24px 24px 8px">
${p.test ? `<p style="margin:0 0 12px;padding:8px 12px;border-radius:10px;background:${PAPER};font-size:13px;line-height:1.5">This is a test. Only you received it.</p>` : ""}
<p style="margin:0 0 4px;color:${STAMP};font-size:13px;font-weight:600">${e(p.certificateName)} certificate</p>
<h1 style="margin:0 0 8px;font-size:22px;line-height:1.25">${e(p.eventTitle)}</h1>
<p style="margin:0 0 16px;font-size:15px;line-height:1.5">Hi ${e(p.guestName)}, ${e(p.issuer)} issued you a certificate. View it, download it as a PDF or image, or add it to LinkedIn.</p>
<a href="${e(p.url)}" style="display:inline-block;padding:12px 20px;border-radius:12px;background:${STAMP};color:${PAPER};font-size:15px;font-weight:600;text-decoration:none">View certificate</a>
</td></tr>
<tr><td style="padding:16px 24px 24px">
<p style="margin:0;color:${MUTED};font-size:13px;line-height:1.5">Reply to this email to reach the organizer.</p>
</td></tr>
</table>
</td></tr></table>
</body></html>`;
}

/**
 * The organizer's answer to a guest's name fix: approved (the certificate
 * now shows the new name, at the same link) or declined, with the
 * organizer's note if they left one. Same look, same one button.
 */
export type NameFixEmail = {
	approved: boolean;
	/** The name now on the certificate. */
	guestName: string;
	/** What they asked for. */
	askedName: string;
	certificateName: string;
	eventTitle: string;
	note: string | null;
	url: string;
};

export function nameFixSubject(p: NameFixEmail): string {
	return p.approved
		? `Your ${p.certificateName} certificate now reads ${p.guestName}`
		: `About the name on your ${p.certificateName} certificate`;
}

function nameFixLines(p: NameFixEmail): string[] {
	return p.approved
		? [
				`The organizer of ${p.eventTitle} corrected the name on your certificate to ${p.guestName}.`,
				"Its link and ID stay the same, so anywhere you've shared it shows the new name. Download it again for a copy with the new name.",
			]
		: [
				`The organizer of ${p.eventTitle} kept the name on your certificate as ${p.guestName}, rather than ${p.askedName}.`,
				...(p.note ? [`Their note: ${p.note}`] : []),
			];
}

export function nameFixText(p: NameFixEmail): string {
	return [
		`Hi ${p.guestName},`,
		"",
		...nameFixLines(p).flatMap((line) => [line, ""]),
		`View your certificate: ${p.url}`,
		"",
		"Reply to this email to reach the organizer.",
	].join("\n");
}

export function nameFixHtml(p: NameFixEmail): string {
	const e = escapeHtml;
	return `<!doctype html>
<html lang="en"><body style="margin:0;padding:24px 12px;background:${PAPER};font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:${INK}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:440px;background:${SURFACE};border:1px solid ${PERFORATION};border-radius:18px">
<tr><td style="padding:24px 24px 8px">
<p style="margin:0 0 4px;color:${STAMP};font-size:13px;font-weight:600">${e(p.certificateName)} certificate</p>
<h1 style="margin:0 0 8px;font-size:22px;line-height:1.25">${p.approved ? "Name corrected" : "Name kept as it was"}</h1>
<p style="margin:0 0 8px;font-size:15px;line-height:1.5">Hi ${e(p.guestName)},</p>
${nameFixLines(p)
	.map(
		(line) =>
			`<p style="margin:0 0 12px;font-size:15px;line-height:1.5">${e(line)}</p>`,
	)
	.join("\n")}
<a href="${e(p.url)}" style="display:inline-block;margin-top:4px;padding:12px 20px;border-radius:12px;background:${STAMP};color:${PAPER};font-size:15px;font-weight:600;text-decoration:none">View certificate</a>
</td></tr>
<tr><td style="padding:16px 24px 24px">
<p style="margin:0;color:${MUTED};font-size:13px;line-height:1.5">Reply to this email to reach the organizer.</p>
</td></tr>
</table>
</td></tr></table>
</body></html>`;
}
