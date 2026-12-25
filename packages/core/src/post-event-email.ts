import { z } from "zod";
import { webUrl } from "./links.ts";

/**
 * The emails an event sends after it ends: a thank-you to guests who were
 * checked in, and a "sorry we missed you" to confirmed guests who weren't.
 * The organizer edits the words inside the email itself; the layout, fonts
 * and colours are fixed, so every email stays readable and safe.
 *
 * An email is a fixed set of blocks: a heading, a few paragraphs, an
 * optional button and a sign-off. Paragraphs are runs of text, each plain,
 * bold or a link, never HTML. Fill-ins such as {guest_name} are written in
 * the text and filled for each guest when it is sent.
 *
 * Checked the same way in the editor and on the server; the database holds
 * the outline again (post_event_emails migration).
 */

export const POST_EMAIL_KINDS = ["thank_you", "missed"] as const;
export type PostEmailKind = (typeof POST_EMAIL_KINDS)[number];

export const POST_EMAIL_SUBJECT_MAX = 150;
export const POST_EMAIL_HEADING_MAX = 120;
export const POST_EMAIL_SIGNOFF_MAX = 120;
export const POST_EMAIL_PARAGRAPHS_MAX = 8;
export const POST_EMAIL_RUNS_MAX = 40;
export const POST_EMAIL_TEXT_MAX = 4000;
export const POST_EMAIL_BUTTON_LABEL_MAX = 40;
export const POST_EMAIL_URL_MAX = 500;

/** What the organizer can fill in, each guest's own at sending. */
export const MAIL_FIELDS = [
	"guest_name",
	"event_title",
	"event_date",
	"hosted_by",
] as const;
export type MailField = (typeof MAIL_FIELDS)[number];

export const MAIL_FIELD_LABELS: Record<MailField, string> = {
	guest_name: "Guest name",
	event_title: "Event name",
	event_date: "Event date",
	hosted_by: "Hosted by",
};

export type MailValues = Record<MailField, string>;

const FILL_IN = /\{([a-z_]+)\}/g;

/** Every {…} in the text names a known fill-in. */
function knownFillIns(text: string): boolean {
	for (const [, name] of text.matchAll(FILL_IN))
		if (!(MAIL_FIELDS as readonly string[]).includes(name ?? "")) return false;
	return true;
}

/** No control characters except line breaks inside a paragraph's text. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: finding them is the point
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f]/;

function text(max: number, { lineBreaks = false } = {}) {
	return z
		.string()
		.max(max)
		.refine((s) => !CONTROL.test(s) && (lineBreaks || !s.includes("\n")), {
			message: "Remove the special characters.",
		})
		.refine(knownFillIns, { message: "Use only the fill-ins listed." });
}

/** A web address a guest can open: https only, no spaces. */
export const mailUrl = z
	.string()
	.max(POST_EMAIL_URL_MAX)
	.refine(
		(s) => {
			if (!/^https:\/\/[^\s]+$/.test(s)) return false;
			try {
				return new URL(s).protocol === "https:";
			} catch {
				return false;
			}
		},
		{ message: "Use a full web address starting with https://" },
	);

export const mailRun = z
	.object({
		text: text(1000, { lineBreaks: true }).pipe(z.string().min(1)),
		bold: z.literal(true).optional(),
		href: mailUrl.optional(),
	})
	.strict();
export type MailRun = z.infer<typeof mailRun>;

export const mailParagraph = z.array(mailRun).min(1).max(POST_EMAIL_RUNS_MAX);
export type MailParagraph = z.infer<typeof mailParagraph>;

export const mailButton = z
	.object({
		label: text(POST_EMAIL_BUTTON_LABEL_MAX).pipe(
			z.string().trim().min(1, "Give the button a label."),
		),
		url: mailUrl,
	})
	.strict();

export const postEmailContent = z
	.object({
		heading: text(POST_EMAIL_HEADING_MAX),
		paragraphs: z
			.array(mailParagraph)
			.min(1, "Write a message.")
			.max(POST_EMAIL_PARAGRAPHS_MAX, "Use at most 8 paragraphs."),
		button: mailButton.nullable(),
		signoff: text(POST_EMAIL_SIGNOFF_MAX),
	})
	.strict()
	.refine((c) => contentLength(c) <= POST_EMAIL_TEXT_MAX, {
		message: "The message is too long. Keep it shorter.",
	});
export type PostEmailContent = z.infer<typeof postEmailContent>;

export const postEmailSubject = text(POST_EMAIL_SUBJECT_MAX).pipe(
	z.string().trim().min(1, "Write a subject."),
);

/** Every character of words the organizer wrote, for the length limit. */
export function contentLength(c: {
	heading: string;
	paragraphs: { text: string }[][];
	button: { label: string } | null;
	signoff: string;
}): number {
	let n = c.heading.length + c.signoff.length + (c.button?.label.length ?? 0);
	for (const p of c.paragraphs) for (const r of p) n += r.text.length;
	return n;
}

/** The ready-made words, so turning an email on takes one step. */
export const POST_EMAIL_DEFAULTS: Record<
	PostEmailKind,
	{ subject: string; content: PostEmailContent }
> = {
	thank_you: {
		subject: "Thanks for coming to {event_title}",
		content: {
			heading: "Thanks for coming, {guest_name}!",
			paragraphs: [
				[
					{
						text: "It was great to have you at {event_title}. We hope you enjoyed it.",
					},
				],
				[{ text: "We'd love to see you at the next one." }],
			],
			button: null,
			signoff: "Team {hosted_by}",
		},
	},
	missed: {
		subject: "We missed you at {event_title}",
		content: {
			heading: "We missed you, {guest_name}",
			paragraphs: [
				[
					{
						text: "You were registered for {event_title}, but we didn't see you there. We hope everything is all right.",
					},
				],
				[{ text: "We'd love to see you at the next one." }],
			],
			button: null,
			signoff: "Team {hosted_by}",
		},
	},
};

/**
 * Fills each {field} with the guest's own value. An unknown or empty one
 * becomes nothing, never a raw "{…}" in a sent email.
 */
export function fillIn(text: string, values: Partial<MailValues>): string {
	return text.replace(FILL_IN, (_, name: string) =>
		(MAIL_FIELDS as readonly string[]).includes(name)
			? (values[name as MailField] ?? "")
			: "",
	);
}

// ---------------------------------------------------------------------------
// Feedback: the rating a checked-in guest gives from the thank-you email.
// ---------------------------------------------------------------------------

export const FEEDBACK_COMMENT_MAX = 1000;

/** What each number means, shown beside it to the guest. */
export const FEEDBACK_LABELS = [
	"Poor",
	"Fair",
	"Good",
	"Very good",
	"Great",
] as const;

/** The rating question in the thank-you email: fixed words. */
export function ratingQuestion(eventTitle: string): string {
	return `How was ${eventTitle}?`;
}
export const RATING_NOTE =
	"Tap a number. A page opens where you can add a comment and send it.";

/**
 * A guest's answer: a whole number 1 to 5, and a comment that may be empty.
 * Line breaks are kept (as \n); other control characters are refused, as
 * the database refuses them.
 */
export const feedbackAnswer = z.object({
	rating: z.number().int().min(1).max(5),
	comment: z
		.string()
		.max(FEEDBACK_COMMENT_MAX * 2)
		.transform((s) => s.replace(/\r\n?/g, "\n").trim())
		.pipe(
			z
				.string()
				.max(FEEDBACK_COMMENT_MAX, "Keep the comment to 1,000 characters.")
				// biome-ignore lint/suspicious/noControlCharactersInRegex: refusing them is the point
				.refine((s) => !/[\x01-\x09\x0b-\x1f\x7f]/.test(s), {
					message: "The comment has a character that can't be saved.",
				}),
		),
});
export type FeedbackAnswer = z.infer<typeof feedbackAnswer>;

// ---------------------------------------------------------------------------
// Photos and recap: two optional links shown on the event page once it ends.
// ---------------------------------------------------------------------------

export const RECAP_URL_MAX = 500;

/**
 * A recap link as typed: empty for none, else a web address (https; a bare
 * domain gets https), at most 500 characters, as the database holds it.
 */
export const recapLink = z
	.string()
	.max(RECAP_URL_MAX * 2)
	.transform((s) => s.trim())
	.transform((s, ctx) => {
		if (!s) return null;
		const url = webUrl(s);
		if (!url) {
			ctx.addIssue({
				code: "custom",
				message: "Use a full web address that starts with https://.",
			});
			return z.NEVER;
		}
		const href = url.toString();
		if (href.length > RECAP_URL_MAX || /\s/.test(href)) {
			ctx.addIssue({
				code: "custom",
				message: "Keep the link to 500 characters.",
			});
			return z.NEVER;
		}
		return href;
	});

export const recapLinks = z.object({ video: recapLink, album: recapLink });
export type RecapLinks = z.infer<typeof recapLinks>;
