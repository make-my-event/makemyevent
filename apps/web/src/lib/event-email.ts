import "server-only";
import { asVisitor } from "./db";
import {
	type Email,
	type SendResult,
	sendEmail,
	unsubscribeHeaders,
} from "./email";
import { fromName, mailKey, openLogin, sendThrough } from "./mail-server";
import { claimOnce, forget, keep, recall } from "./shared-cache";

/**
 * An email from an event to one of its guests: a pass, a cancellation, a
 * waiting-list offer, a ticket invite. When the event's organization has
 * its own mail server (Custom mail), it goes through that, from the
 * organization's address; otherwise, and whenever that server fails, from
 * MakeMyEvent's, replies going to the organization's address. A guest
 * always gets their email.
 *
 * A failure is noted for the organization's settings to show, and for ten
 * minutes after one the server is passed over, so a list of guests isn't
 * held up by a server that is down.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const FAILURE_KEPT_MS = 7 * DAY_MS;
const PASS_OVER_MS = 10 * 60 * 1000;

export type MailFailure = { at: number; message: string };

const failureKey = (orgId: string) => `mail-failed:${orgId}`;

/** The last time the organization's server failed, in the past week. */
export async function lastMailFailure(
	orgId: string,
): Promise<MailFailure | null> {
	const raw = await recall(failureKey(orgId));
	if (!raw) return null;
	try {
		const value = JSON.parse(raw) as Partial<MailFailure>;
		return typeof value.at === "number" && typeof value.message === "string"
			? { at: value.at, message: value.message }
			: null;
	} catch {
		return null;
	}
}

/** After the settings are saved again, the old failure no longer applies. */
export async function clearMailFailure(orgId: string): Promise<void> {
	await forget(failureKey(orgId));
}

type Server = {
	orgId: string;
	orgName: string;
	fromAddress: string;
	sealed: string;
};

async function serverFor(eventId: string): Promise<Server | null> {
	try {
		const rows = await asVisitor(
			(tx) =>
				tx.$queryRaw<
					{
						organization_id: string;
						org_name: string;
						from_address: string;
						sealed: string;
					}[]
				>`SELECT * FROM app.event_mail_server(${eventId}::uuid)`,
		);
		const row = rows[0];
		return row
			? {
					orgId: row.organization_id,
					orgName: row.org_name,
					fromAddress: row.from_address,
					sealed: row.sealed,
				}
			: null;
	} catch (error) {
		// The default sender still works; this one send goes that way.
		console.error(
			JSON.stringify({
				event: "event_email.server_lookup_failed",
				message: error instanceof Error ? error.message : String(error),
			}),
		);
		return null;
	}
}

export async function sendEventEmail(
	eventId: string,
	email: Email,
): Promise<SendResult> {
	const server = await serverFor(eventId);
	if (!server) return sendEmail(email);
	const fallback = () =>
		sendEmail({ ...email, replyTo: email.replyTo ?? server.fromAddress });

	const master = mailKey();
	const login = master ? openLogin(master, server.sealed) : null;
	if (!login) {
		await noteFailure(
			server.orgId,
			"The saved login can't be read any more. Enter the password again.",
		);
		return fallback();
	}
	const failure = await lastMailFailure(server.orgId);
	if (failure && Date.now() - failure.at < PASS_OVER_MS) return fallback();

	// SMTP has no idempotency key of its own: a retry of the same email
	// within the day is not sent twice.
	const claim = `smtp-sent:${email.idempotencyKey}`;
	if (!(await claimOnce(claim, DAY_MS))) return { ok: true };
	const sent = await sendThrough(login, {
		from: { name: fromName(server.orgName), address: server.fromAddress },
		to: email.to,
		subject: email.subject,
		html: email.html,
		text: email.text,
		...(email.replyTo ? { replyTo: email.replyTo } : {}),
		...(email.attachments ? { attachments: email.attachments } : {}),
		...(email.unsubscribeUrl
			? { headers: unsubscribeHeaders(email.unsubscribeUrl) }
			: {}),
	});
	if (sent.ok) return sent;
	await forget(claim);
	await noteFailure(server.orgId, sent.message);
	return fallback();
}

async function noteFailure(orgId: string, message: string) {
	console.error(
		JSON.stringify({ event: "event_email.custom_mail_failed", orgId, message }),
	);
	await keep(
		failureKey(orgId),
		JSON.stringify({ at: Date.now(), message } satisfies MailFailure),
		FAILURE_KEPT_MS,
	);
}
