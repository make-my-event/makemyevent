import {
	FEEDBACK_LABELS,
	fillIn,
	RATING_NOTE,
	ratingQuestion,
	type MailValues,
	type PostEmailContent,
} from "@makemyevent/core/post-event-email";
import { escapeHtml } from "./text.ts";

/**
 * An event's thank-you or sorry email, as each guest gets it: the words the
 * organizer wrote, with their fill-ins, laid out as the editor shows them
 * (the logo, the event's name, the heading, the message, the button, the
 * sign-off, the fixed rating question when the organizer asks for one,
 * then the footer with the unsubscribe link).
 *
 * The words come only from blocks the core schema checked (plain text,
 * bold, https links), and every piece is escaped here, so nothing the
 * organizer types can become markup. A fill-in with no value is left out,
 * never shown as {…}.
 *
 * Styled inline, in the colours of design-spec.md written out, as the other
 * emails are (an email can't read our tokens). Pure, for tests.
 */

export type PostEmailParts = {
	subject: string;
	content: PostEmailContent;
	values: MailValues;
	eventTitle: string;
	/** The event's logo, or null for none. */
	logoUrl: string | null;
	/** The guest's own signed link; a test carries a dead one. */
	unsubscribeUrl: string;
	/** A test, sent to the organizer. */
	test: boolean;
	/**
	 * The thank-you's "Ask for a rating": the guest's own signed rating
	 * link, to which ?r=1…5 is added. Null leaves the question out.
	 */
	ratingUrl: string | null;
};

const INK = "#1B1A18";
const PAPER = "#F7F6F2";
const SURFACE = "#FEFDFC";
const STAMP = "#1F7A4D";
const PERFORATION = "#DAD6CC";
/** muted: 65% ink over paper, worked out, since email has no color-mix(). */
const MUTED = "#686764";

const TEST_NOTE = "This is a test. Only you received it.";

function ratingLink(base: string, n: number): string {
	return `${base}?r=${n}`;
}

/** One line of text with fill-ins: no line breaks, no runs of spaces. */
function line(text: string, values: MailValues): string {
	return fillIn(text, values).replace(/\s+/g, " ").trim();
}

export function postEmailSubjectLine(p: PostEmailParts): string {
	return `${p.test ? "[Test] " : ""}${line(p.subject, p.values)}`;
}

function runsHtml(
	runs: PostEmailContent["paragraphs"][number],
	values: MailValues,
): string {
	return runs
		.map((run) => {
			let html = escapeHtml(fillIn(run.text, values)).replace(/\n/g, "<br>");
			if (run.bold) html = `<strong>${html}</strong>`;
			if (run.href)
				html = `<a href="${escapeHtml(run.href)}" style="color:${STAMP};text-decoration:underline">${html}</a>`;
			return html;
		})
		.join("");
}

function runsText(
	runs: PostEmailContent["paragraphs"][number],
	values: MailValues,
): string {
	return runs
		.map((run) => {
			const text = fillIn(run.text, values);
			return run.href ? `${text} (${run.href})` : text;
		})
		.join("");
}

export function postEmailText(p: PostEmailParts): string {
	const { content, values } = p;
	return [
		...(p.test ? [TEST_NOTE, ""] : []),
		line(content.heading, values),
		"",
		...content.paragraphs.flatMap((para) => [runsText(para, values), ""]),
		...(content.button
			? [`${line(content.button.label, values)}: ${content.button.url}`, ""]
			: []),
		...(content.signoff ? [line(content.signoff, values), ""] : []),
		...(p.ratingUrl
			? [
					ratingQuestion(p.eventTitle),
					...FEEDBACK_LABELS.map(
						(label, i) =>
							`${i + 1} ${label}: ${ratingLink(p.ratingUrl as string, i + 1)}`,
					),
					"",
				]
			: []),
		"Reply to this email to reach the organizer.",
		`Don't want emails like this from ${p.eventTitle}? Unsubscribe: ${p.unsubscribeUrl}`,
	].join("\n");
}

export function postEmailHtml(p: PostEmailParts): string {
	const e = escapeHtml;
	const { content, values } = p;
	const para = (html: string, last = false) =>
		`<p style="margin:0 0 ${last ? 16 : 12}px;font-size:15px;line-height:1.5">${html}</p>`;
	return `<!doctype html>
<html lang="en"><body style="margin:0;padding:24px 12px;background:${PAPER};font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:${INK}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:440px;background:${SURFACE};border:1px solid ${PERFORATION};border-radius:18px">
<tr><td style="padding:24px 24px 8px">
${p.test ? `<p style="margin:0 0 12px;padding:8px 12px;border-radius:10px;background:${PAPER};font-size:13px;line-height:1.5">${TEST_NOTE}</p>` : ""}
${p.logoUrl ? `<img src="${e(p.logoUrl)}" width="48" height="48" alt="${e(p.eventTitle)}" style="display:block;margin:0 0 12px;border-radius:12px;object-fit:cover">` : ""}
<p style="margin:0 0 8px;color:${STAMP};font-size:13px;font-weight:600">${e(p.eventTitle)}</p>
<h1 style="margin:0 0 12px;font-size:22px;line-height:1.25">${e(line(content.heading, values))}</h1>
${content.paragraphs
	.map((runs, i) =>
		para(runsHtml(runs, values), i === content.paragraphs.length - 1),
	)
	.join("\n")}
${
	content.button
		? `<a href="${e(content.button.url)}" style="display:inline-block;margin:0 0 16px;padding:12px 20px;border-radius:12px;background:${STAMP};color:${PAPER};font-size:15px;font-weight:600;text-decoration:none">${e(line(content.button.label, values))}</a>`
		: ""
}
${content.signoff ? para(e(line(content.signoff, values))) : ""}
</td></tr>
${p.ratingUrl ? ratingHtml(p.ratingUrl, p.eventTitle) : ""}
<tr><td style="padding:16px 24px 24px;border-top:1px solid ${PERFORATION}">
<p style="margin:0 0 4px;color:${MUTED};font-size:13px;line-height:1.5">Reply to this email to reach the organizer.</p>
<p style="margin:0;color:${MUTED};font-size:13px;line-height:1.5">Don't want emails like this from ${e(p.eventTitle)}? <a href="${e(p.unsubscribeUrl)}" style="color:${MUTED};text-decoration:underline">Unsubscribe</a></p>
</td></tr>
</table>
</td></tr></table>
</body></html>`;
}

/**
 * Five numbers in a row, each a link to the guest's rating page with that
 * number picked. A table, so every mail app keeps them side by side.
 */
function ratingHtml(base: string, eventTitle: string): string {
	const e = escapeHtml;
	const cells = FEEDBACK_LABELS.map(
		(label, i) =>
			`<td width="20%" style="padding:0 3px"><a href="${e(ratingLink(base, i + 1))}" style="display:block;padding:10px 0;border:1px solid ${PERFORATION};border-radius:10px;background:${PAPER};color:${INK};text-align:center;text-decoration:none"><span style="display:block;font-size:20px;font-weight:600;line-height:1.2">${i + 1}</span><span style="display:block;color:${MUTED};font-size:12px;line-height:1.3">${e(label)}</span></a></td>`,
	).join("");
	return `<tr><td style="padding:16px 21px 20px;border-top:1px solid ${PERFORATION}">
<p style="margin:0 3px 12px;font-size:16px;font-weight:600;line-height:1.3">${e(ratingQuestion(eventTitle))}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>${cells}</tr></table>
<p style="margin:10px 3px 0;color:${MUTED};font-size:13px;line-height:1.5">${e(RATING_NOTE)}</p>
</td></tr>`;
}
