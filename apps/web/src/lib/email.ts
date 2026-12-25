import "server-only";
import { senderOf } from "./sender";

/**
 * Sending email through Resend's HTTP API: one request per message, no
 * package. Configured by RESEND_API_KEY and EMAIL_FROM in the app's
 * environment; without them, sending says so instead of failing.
 */

export type Attachment = {
	filename: string;
	/** Base64. */
	content: string;
	/** For an image shown inside the email: <img src="cid:{contentId}">. */
	contentId?: string;
};

export type Email = {
	to: string;
	subject: string;
	html: string;
	text: string;
	attachments?: Attachment[];
	/** Where a reply goes, when not to the sender. */
	replyTo?: string;
	/** The same key twice sends once: a retried request never doubles. */
	idempotencyKey: string;
	/**
	 * Labels Resend sends back on its webhooks (ASCII letters, numbers, _ and
	 * -): how a bounce or spam report finds its sender (lib/resend-webhook.ts).
	 */
	tags?: Record<string, string>;
	/**
	 * One-click unsubscribe (RFC 8058): the List-Unsubscribe headers mail
	 * apps show their own button for. An https URL that takes a POST.
	 */
	unsubscribeUrl?: string;
};

/** The headers for `unsubscribeUrl`, for either way of sending. */
export function unsubscribeHeaders(url: string): Record<string, string> {
	return {
		"List-Unsubscribe": `<${url}>`,
		"List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
	};
}

export type SendResult =
	| { ok: true }
	| { ok: false; message: string; retry: boolean };

export function emailConfigured(): boolean {
	return Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM);
}

export const EMAIL_NOT_SET_UP =
	"Email isn't set up on this site yet. It needs RESEND_API_KEY and EMAIL_FROM.";

export const SENDER_INVALID =
	"Email can't be sent: the site's sender address (EMAIL_FROM) isn't written as name@domain or Name <name@domain>.";

export async function sendEmail(email: Email): Promise<SendResult> {
	const key = process.env.RESEND_API_KEY;
	if (!key || !process.env.EMAIL_FROM)
		return { ok: false, message: EMAIL_NOT_SET_UP, retry: false };
	const from = senderOf(process.env.EMAIL_FROM);
	if (!from) {
		console.error("email: EMAIL_FROM is not a sender the service accepts");
		return { ok: false, message: SENDER_INVALID, retry: false };
	}
	let response: Response;
	try {
		response = await fetch("https://api.resend.com/emails", {
			method: "POST",
			headers: {
				Authorization: `Bearer ${key}`,
				"Content-Type": "application/json",
				"Idempotency-Key": email.idempotencyKey,
			},
			body: JSON.stringify({
				from,
				to: [email.to],
				subject: email.subject,
				html: email.html,
				text: email.text,
				...(email.replyTo ? { reply_to: email.replyTo } : {}),
				...(email.unsubscribeUrl
					? { headers: unsubscribeHeaders(email.unsubscribeUrl) }
					: {}),
				...(email.tags
					? {
							tags: Object.entries(email.tags).map(([name, value]) => ({
								name,
								value,
							})),
						}
					: {}),
				attachments: email.attachments?.map((a) => ({
					filename: a.filename,
					content: a.content,
					...(a.contentId ? { content_id: a.contentId } : {}),
				})),
			}),
			signal: AbortSignal.timeout(10_000),
		});
	} catch {
		return {
			ok: false,
			message: "The email service didn't answer. Try again.",
			retry: true,
		};
	}
	if (response.ok) return { ok: true };
	// Their message, not their key: Resend's errors name the problem.
	let detail = "";
	try {
		const body = (await response.json()) as { message?: unknown };
		if (typeof body.message === "string") detail = body.message.slice(0, 200);
	} catch {
		// No body worth reading.
	}
	return {
		ok: false,
		message: detail
			? `The email service refused it: ${detail}`
			: "The email service refused it.",
		retry: response.status === 429 || response.status >= 500,
	};
}
