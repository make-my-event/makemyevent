import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * The link to an order's page, /orders/<token>: where Cashfree sends the
 * guest back after paying. A signed token, never the bare order id, so one
 * order's page can't be opened by changing an id in a URL.
 *
 *   O1.<base64url: order id (16 bytes) · MAC (16 bytes)>
 *
 * The MAC is under HMAC(master, "order"), a key used for nothing else, so a
 * ticket pass or view link can never be read as an order link, or the other
 * way round. 46 characters: well inside the 250 Cashfree allows a return
 * URL.
 *
 * The page shows the order's state only, never the buyer's details, and
 * confirms nothing itself: it asks Cashfree (lib/settle-order.ts).
 *
 * Pure: the master key (TICKET_SIGNING_KEY, see masterKey) is passed in.
 */

const PREFIX = "O1.";
const MAC_BYTES = 16;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function key(master: Buffer): Buffer {
	return createHmac("sha256", master).update("order").digest();
}

function mac(master: Buffer, body: Buffer): Buffer {
	return createHmac("sha256", key(master))
		.update(body)
		.digest()
		.subarray(0, MAC_BYTES);
}

export function signOrder(master: Buffer, orderId: string): string {
	if (!UUID.test(orderId)) throw new Error("Not a uuid");
	const body = Buffer.from(orderId.replace(/-/g, ""), "hex");
	return (
		PREFIX + Buffer.concat([body, mac(master, body)]).toString("base64url")
	);
}

/** The order id, or null for anything this server didn't sign. */
export function readOrder(master: Buffer, token: string): string | null {
	if (typeof token !== "string" || !token.startsWith(PREFIX)) return null;
	const encoded = token.slice(PREFIX.length);
	if (!/^[A-Za-z0-9_-]{43}$/.test(encoded)) return null;
	const bytes = Buffer.from(encoded, "base64url");
	if (bytes.length !== 16 + MAC_BYTES) return null;
	// One spelling per link: the last character carries two spare bits the
	// decoder drops, so without this four different links read as one.
	if (bytes.toString("base64url") !== encoded) return null;
	const body = bytes.subarray(0, 16);
	if (!timingSafeEqual(bytes.subarray(16), mac(master, body))) return null;
	const hex = body.toString("hex");
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
