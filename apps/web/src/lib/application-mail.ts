import "server-only";
import {
	type ApplicationEmail,
	applicationHtml,
	applicationSubject,
	applicationText,
} from "@/lib/application-email";
import { emailConfigured } from "@/lib/email";
import { sendEventEmail } from "@/lib/event-email";
import { env } from "@/lib/env";
import { masterKey, signView } from "@/lib/pass-token";
import { limited } from "@/lib/rate-limit";
import { offerWhen } from "@/lib/waitlist";

/**
 * Sends one email about an application (application-email.ts), with the
 * signed link to the guest's page. Never throws: the application stands
 * whether or not the email goes, and the guest's page shows it.
 */
function failed(kind: string, registrationId: string, why: string): false {
	console.error(
		JSON.stringify({
			event: "application.email_failed",
			kind,
			registration: registrationId,
			why,
		}),
	);
	return false;
}

export async function sendApplicationEmail(input: {
	event: {
		id: string;
		title: string;
		startsAt: Date | null;
		timeZone: string | null;
		ticketKeyVersion: number;
	};
	registrationId: string;
	to: string;
	ticketName: string;
	kind: ApplicationEmail["kind"];
	payLater?: boolean;
	reason?: string | null;
	resubmit?: boolean;
	/** Tells one send from a retry of it: the same key is sent once. */
	idempotencyKey: string;
}): Promise<boolean> {
	const master = masterKey();
	if (!master || !emailConfigured())
		return failed(input.kind, input.registrationId, "not set up");
	try {
		if (await limited("application.email", { email: input.to }))
			return failed(input.kind, input.registrationId, "rate limited");
		const url = `${env.appUrl}/t/${signView(master, {
			eventId: input.event.id,
			registrationId: input.registrationId,
			version: input.event.ticketKeyVersion,
		})}`;
		const details: ApplicationEmail = {
			kind: input.kind,
			eventTitle: input.event.title,
			ticketName: input.ticketName,
			when: input.event.startsAt
				? offerWhen(input.event.startsAt, input.event.timeZone)
				: null,
			url,
			payLater: input.payLater ?? false,
			reason: input.reason ?? null,
			resubmit: input.resubmit ?? false,
		};
		const sent = await sendEventEmail(input.event.id, {
			to: input.to,
			subject: applicationSubject(details),
			html: applicationHtml(details),
			text: applicationText(details),
			idempotencyKey: input.idempotencyKey,
		});
		if (!sent.ok) return failed(input.kind, input.registrationId, sent.message);
		console.info(
			JSON.stringify({
				event: "application.email_sent",
				kind: input.kind,
				registration: input.registrationId,
			}),
		);
		return true;
	} catch (error) {
		return failed(
			input.kind,
			input.registrationId,
			error instanceof Error ? error.message : "error",
		);
	}
}
