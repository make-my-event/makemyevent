import "server-only";
import { formatRupees } from "@makemyevent/core";
import { asPayments } from "./db";
import { emailConfigured } from "./email";
import { env } from "./env";
import { masterKey, signView } from "./pass-token";
import { client, fromQstash } from "./payment-sync";
import { limited } from "./rate-limit";
import { offerHtml, offerSubject, offerText } from "./waitlist-offer-email";
import { sendEventEmail } from "./event-email";

/**
 * Waiting-list offers (20261218110000_waitlist_offers), made and emailed.
 *
 * `runWaitlist(event)` brings the event's lists up to date in the database
 * (lapsed offers passed on, freed places offered in Automatic), emails each
 * new offer a link to the guest's ticket page, and asks QStash to call
 * /api/waitlist/due when the soonest offer ends, so an unclaimed place moves
 * on without anyone visiting. It runs wherever a place may have freed: a
 * guest cancelled or was removed, a ticket's limits changed, an order ended,
 * an offer made by hand.
 *
 * Nothing it does is decided by what a visitor sends: it runs as
 * app_payments, which can only call the two waitlist functions granted to it.
 */

const PATH = "/api/waitlist/due";

export function dueUrl(): string {
	const origin = (process.env.PAYMENTS_SYNC_ORIGIN || env.appUrl).replace(
		/\/$/,
		"",
	);
	return `${origin}${PATH}`;
}

export function fromQstashDue(
	signature: string | null,
	body: string,
): Promise<boolean> {
	return fromQstash(signature, body, dueUrl());
}

type Due = {
	registration_id: string | null;
	event_id: string;
	ticket_name: string | null;
	price_minor: bigint | null;
	attendee_name: string | null;
	attendee_email: string | null;
	offer_expires_at: Date | null;
	event_title: string | null;
	starts_at: Date | null;
	time_zone: string | null;
	key_version: number | null;
	next_end: Date | null;
};

/** "Sat, 12 Dec, 10:00 AM IST", on the event's clock, for offer emails. */
export const offerWhen = (moment: Date, zone: string | null) =>
	new Intl.DateTimeFormat("en-IN", {
		weekday: "short",
		day: "numeric",
		month: "short",
		hour: "numeric",
		minute: "2-digit",
		timeZone: zone ?? "Asia/Kolkata",
		timeZoneName: "short",
	}).format(moment);

/** How many offers were emailed. Never throws: an offer not emailed now is
 * still held, shown on Guests, and emailed on the next run. */
export async function runWaitlist(eventId: string): Promise<number> {
	let rows: Due[];
	try {
		rows = await asPayments(
			(tx) =>
				tx.$queryRaw<Due[]>`SELECT * FROM app.waitlist_due(${eventId}::uuid)`,
		);
	} catch (error) {
		console.error(
			JSON.stringify({
				event: "waitlist.run_failed",
				eventId,
				detail: error instanceof Error ? error.name : "",
			}),
		);
		return 0;
	}

	const master = masterKey();
	let sent = 0;
	for (const row of rows) {
		if (!row.registration_id || !row.attendee_email || !row.offer_expires_at)
			continue;
		if (!master || !emailConfigured()) break;
		const slow = await limited("waitlist.offer_email", {
			email: row.attendee_email,
		});
		if (slow) continue;
		const url = `${env.appUrl}/t/${signView(master, {
			eventId,
			registrationId: row.registration_id,
			version: row.key_version ?? 1,
		})}`;
		const price =
			row.price_minor && row.price_minor > 0n ? row.price_minor : null;
		const details = {
			eventTitle: row.event_title ?? "",
			ticketName: row.ticket_name ?? "",
			when: row.starts_at ? offerWhen(row.starts_at, row.time_zone) : null,
			until: offerWhen(row.offer_expires_at, row.time_zone),
			price: price ? formatRupees(price) : null,
			url,
		};
		const result = await sendEventEmail(eventId, {
			to: row.attendee_email,
			subject: offerSubject(details),
			html: offerHtml(details),
			text: offerText(details),
			// One email per offer: offered again later is a new offer.
			idempotencyKey: `waitlist-offer:${row.registration_id}:${row.offer_expires_at.getTime()}`,
		});
		if (!result.ok) continue;
		await asPayments(
			(tx) =>
				tx.$executeRaw`SELECT app.mark_offer_sent(${row.registration_id}::uuid)`,
		).catch(() => undefined);
		sent += 1;
	}

	const next = rows.find((row) => row.next_end)?.next_end ?? null;
	if (next) await scheduleDue(eventId, next);
	return sent;
}

/** QStash calls back a moment after `at`, for this event: when an unpaid
 * order's hold ends, say, so its place goes to the waiting list. */
export async function scheduleDue(eventId: string, at: Date): Promise<void> {
	const qstash = client();
	if (!qstash) {
		console.warn(JSON.stringify({ event: "waitlist.not_scheduled", eventId }));
		return;
	}
	const notBefore = Math.ceil(at.getTime() / 1000) + 5;
	try {
		await qstash.publishJSON({
			url: dueUrl(),
			body: { eventId },
			notBefore,
			retries: 3,
			// One call per event per moment, however often this runs.
			deduplicationId: `waitlist-due-${eventId}-${notBefore}`,
		});
	} catch (error) {
		console.error(
			JSON.stringify({
				event: "waitlist.schedule_failed",
				eventId,
				detail: error instanceof Error ? error.name : "",
			}),
		);
	}
}
