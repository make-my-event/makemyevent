import "server-only";
import nodemailer from "nodemailer";
import type { Attachment, SendResult } from "./email";
import { type MailLogin, reach } from "./mail-login";

export {
	fromName,
	type MailLogin,
	mailKey,
	openLogin,
	savedPassword,
	sealLogin,
} from "./mail-login";

/**
 * Talking to an organization's own mail server (Custom mail). Three rules
 * hold for every connection:
 *
 *   - The name is looked up here and the connection goes to the address
 *     found, never to one inside a private or reserved network: a server
 *     name typed in settings must not become a way into ours. TLS still
 *     checks the certificate against the name.
 *   - Always encrypted: 465 from the first byte, 587 and 2525 must upgrade
 *     with STARTTLS or the send stops. TLS 1.2 at least.
 *   - No file or URL is ever read to build a message: attachments are the
 *     bytes passed in.
 *
 * The login is stored sealed (payout-crypto.ts, kind "smtp") as one JSON
 * value, so the stored row can't be reassembled into a working login
 * without the key.
 */

export type MailMessage = {
	from: { name: string; address: string };
	to: string;
	subject: string;
	html: string;
	text: string;
	replyTo?: string;
	attachments?: Attachment[];
	/** Headers of our own making, never anything a person typed. */
	headers?: Record<string, string>;
};

const SITE_NAME = "makemyevent.org";

function transport(login: MailLogin, address: string) {
	return nodemailer.createTransport({
		host: address,
		port: login.port,
		secure: login.port === 465,
		requireTLS: login.port !== 465,
		name: SITE_NAME,
		auth: { user: login.username, pass: login.password },
		tls: { servername: login.host, minVersion: "TLSv1.2" },
		connectionTimeout: 10_000,
		greetingTimeout: 10_000,
		socketTimeout: 20_000,
		disableFileAccess: true,
		disableUrlAccess: true,
	});
}

/** What went wrong, in words an organizer can act on; never the password. */
export function mailError(error: unknown, login: MailLogin): string {
	const code =
		error && typeof error === "object" && "code" in error
			? String((error as { code: unknown }).code)
			: "";
	const where = `${login.host}:${login.port}`;
	switch (code) {
		case "EAUTH":
			return "The server didn’t accept the username or password. Gmail and Outlook need an app password, not your usual one.";
		case "ETLS":
			return `${where} wouldn’t start a secure connection. Try port 465, or 587.`;
		case "ETIMEDOUT":
		case "ECONNECTION":
		case "ESOCKET":
		case "EDNS":
			return `Couldn’t reach ${where}. Check the server name and port.`;
		case "EENVELOPE":
			return "The server refused the sender or the recipient. Check that the From address belongs to this login.";
		case "EMESSAGE":
			return "The server refused the message.";
		default:
			return `${where} refused it.`;
	}
}

/**
 * Logs in to the server and logs out again: whether the settings work,
 * sending nothing.
 */
export async function checkLogin(
	login: MailLogin,
): Promise<{ ok: true } | { ok: false; message: string }> {
	const found = await reach(login.host);
	if (!found.ok) return found;
	const mailer = transport(login, found.address);
	try {
		await mailer.verify();
		return { ok: true };
	} catch (error) {
		return { ok: false, message: mailError(error, login) };
	} finally {
		mailer.close();
	}
}

/**
 * One message through the organization's server. `retry` is false: the
 * caller sends it from MakeMyEvent's own address instead.
 */
export async function sendThrough(
	login: MailLogin,
	message: MailMessage,
): Promise<SendResult> {
	const found = await reach(login.host);
	if (!found.ok) return { ok: false, message: found.message, retry: false };
	const mailer = transport(login, found.address);
	try {
		await mailer.sendMail({
			from: message.from,
			to: message.to,
			subject: message.subject,
			html: message.html,
			text: message.text,
			...(message.replyTo ? { replyTo: message.replyTo } : {}),
			...(message.headers ? { headers: message.headers } : {}),
			attachments: message.attachments?.map((a) => ({
				filename: a.filename,
				content: Buffer.from(a.content, "base64"),
				...(a.contentId ? { cid: a.contentId } : {}),
			})),
		});
		return { ok: true };
	} catch (error) {
		return { ok: false, message: mailError(error, login), retry: false };
	} finally {
		mailer.close();
	}
}
