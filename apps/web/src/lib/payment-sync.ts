import "server-only";
import { Client, Receiver } from "@upstash/qstash";
import { env } from "./env";

/**
 * The scheduled payment sync: the safety net for a guest who closed the tab
 * and whose webhook never came. Each order schedules its own checks through
 * Upstash QStash, which calls /api/payments/sync at the time given; that
 * route settles the order from Cashfree's own record (lib/settle-order.ts)
 * and schedules the next check while it is still open.
 *
 * The timing is Juspay Hyperswitch's payment sync: a first look after a
 * minute, five more five minutes apart, then two thirty minutes apart. That
 * covers the 20-minute hold and Cashfree's own retries, and ends about an
 * hour and a half after checkout.
 *
 * Configured by, in the app's environment (server only):
 *   QSTASH_TOKEN                 to publish
 *   QSTASH_CURRENT_SIGNING_KEY   to check QStash's calls
 *   QSTASH_NEXT_SIGNING_KEY      (keys rotate)
 *   QSTASH_URL                   optional: the local QStash dev server
 *   PAYMENTS_SYNC_ORIGIN         optional: where QStash reaches this app,
 *                                when that isn't NEXT_PUBLIC_APP_URL
 * Without them nothing is scheduled; the webhook and the order page still
 * settle orders, and a warning is logged at checkout.
 */

/** Seconds before each check: attempt 1 is the first. */
export const SYNC_DELAYS = [60, 300, 300, 300, 300, 300, 1800, 1800] as const;
export const SYNC_ATTEMPTS = SYNC_DELAYS.length;

const PATH = "/api/payments/sync";

/** Where QStash sends a check, and what its signature is checked against. */
export function syncUrl(): string {
	const origin = (process.env.PAYMENTS_SYNC_ORIGIN || env.appUrl).replace(
		/\/$/,
		"",
	);
	return `${origin}${PATH}`;
}

/** QStash, when configured; also used by lib/waitlist.ts. */
export function client(): Client | null {
	const token = process.env.QSTASH_TOKEN;
	if (!token) return null;
	return new Client({
		token,
		...(process.env.QSTASH_URL ? { baseUrl: process.env.QSTASH_URL } : {}),
	});
}

/**
 * Schedules check `attempt` (1 to SYNC_ATTEMPTS) of an order. False when it
 * couldn't be: never thrown, since the guest's checkout mustn't fail on it.
 * The deduplication id makes scheduling the same check twice a no-op.
 */
export async function scheduleSync(
	orderId: string,
	attempt: number,
): Promise<boolean> {
	const delay = SYNC_DELAYS[attempt - 1];
	const qstash = client();
	if (!qstash || delay === undefined) {
		if (!qstash)
			console.warn(
				JSON.stringify({ event: "sync.not_configured", order: orderId }),
			);
		return false;
	}
	try {
		await qstash.publishJSON({
			url: syncUrl(),
			body: { orderId, attempt },
			delay,
			retries: 3,
			deduplicationId: `order-sync-${orderId}-${attempt}`,
		});
		return true;
	} catch (error) {
		console.error(
			JSON.stringify({
				event: "sync.schedule_failed",
				order: orderId,
				attempt,
				detail: error instanceof Error ? error.name : "",
			}),
		);
		return false;
	}
}

/**
 * Whether a call to the sync route came from QStash, for that route and
 * this body. QStash's local dev keys are accepted only outside production.
 */
export async function fromQstash(
	signature: string | null,
	body: string,
	url: string = syncUrl(),
): Promise<boolean> {
	const current = process.env.QSTASH_CURRENT_SIGNING_KEY;
	const next = process.env.QSTASH_NEXT_SIGNING_KEY;
	if (!signature || !current || !next) return false;
	const receiver = new Receiver({
		currentSigningKey: current,
		nextSigningKey: next,
		devMode: false,
	});
	try {
		return await receiver.verify({ signature, body, url });
	} catch {
		return false;
	}
}
