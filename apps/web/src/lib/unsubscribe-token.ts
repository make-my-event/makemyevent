import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * The unsubscribe link in an event's optional emails (the thank-you and the
 * sorry email). It names the event and the guest's address and proves the
 * server made it, so nobody can unsubscribe someone else by guessing:
 *
 *   U1.<base64url: event id (16 bytes) · MAC (16) · address (UTF-8)>
 *
 * The key is HMAC(master, "unsubscribe"), so the master key never signs a
 * link itself and no other link can be read as one. Nothing is stored: the
 * same guest always gets the same link.
 *
 * Pure: the master key is passed in, so it can be tested without one.
 */

const PREFIX = "U1.";
const MAC_BYTES = 16;
const ADDRESS_MAX = 320;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function mac(master: Buffer, event: Buffer, address: Buffer): Buffer {
	const key = createHmac("sha256", master).update("unsubscribe").digest();
	return createHmac("sha256", key)
		.update(event)
		.update(address)
		.digest()
		.subarray(0, MAC_BYTES);
}

/** Addresses are kept in lower case, as the opt-out table keeps them. */
function normal(address: string): string {
	return address.trim().toLowerCase();
}

export function signUnsubscribe(
	master: Buffer,
	eventId: string,
	address: string,
): string {
	if (!UUID.test(eventId)) throw new Error("Not a uuid");
	const to = Buffer.from(normal(address), "utf8");
	if (to.length < 3 || to.length > ADDRESS_MAX)
		throw new Error("Not an address");
	const event = Buffer.from(eventId.replace(/-/g, ""), "hex");
	return (
		PREFIX +
		Buffer.concat([event, mac(master, event, to), to]).toString("base64url")
	);
}

/** The event and address, if the server signed this link; null otherwise. */
export function readUnsubscribe(
	master: Buffer,
	token: string,
): { eventId: string; address: string } | null {
	if (
		typeof token !== "string" ||
		!token.startsWith(PREFIX) ||
		token.length > 600
	)
		return null;
	const encoded = token.slice(PREFIX.length);
	const raw = Buffer.from(encoded, "base64url");
	if (raw.length < 16 + MAC_BYTES + 3) return null;
	// One spelling per link (see pass-token.ts).
	if (raw.toString("base64url") !== encoded) return null;
	const event = raw.subarray(0, 16);
	const to = raw.subarray(16 + MAC_BYTES);
	if (to.length > ADDRESS_MAX) return null;
	if (
		!timingSafeEqual(raw.subarray(16, 16 + MAC_BYTES), mac(master, event, to))
	)
		return null;
	const hex = event.toString("hex");
	return {
		eventId: `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`,
		address: to.toString("utf8"),
	};
}
