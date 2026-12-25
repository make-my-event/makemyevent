import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * The rating links in the thank-you email. Each names the event and the
 * guest's registration and proves the server made it, so nobody can answer
 * for someone else by guessing:
 *
 *   F1.<base64url: event id (16 bytes) · registration id (16) · MAC (16)>
 *
 * The key is HMAC(master, "feedback"), so the master key never signs a
 * link itself and no other link (a pass, an unsubscribe) can be read as
 * one. Nothing is stored: the same guest always gets the same link. The
 * chosen number rides beside it as ?r=, and is only a starting choice: the
 * guest presses Send to save it.
 *
 * Pure: the master key is passed in, so it can be tested without one.
 */

const PREFIX = "F1.";
const MAC_BYTES = 16;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function mac(master: Buffer, ids: Buffer): Buffer {
	const key = createHmac("sha256", master).update("feedback").digest();
	return createHmac("sha256", key).update(ids).digest().subarray(0, MAC_BYTES);
}

function bytes(uuid: string): Buffer {
	if (!UUID.test(uuid)) throw new Error("Not a uuid");
	return Buffer.from(uuid.replace(/-/g, ""), "hex");
}

function uuid(raw: Buffer): string {
	const hex = raw.toString("hex");
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function signFeedback(
	master: Buffer,
	eventId: string,
	registrationId: string,
): string {
	const ids = Buffer.concat([bytes(eventId), bytes(registrationId)]);
	return PREFIX + Buffer.concat([ids, mac(master, ids)]).toString("base64url");
}

/** The event and registration, if the server signed this link; else null. */
export function readFeedback(
	master: Buffer,
	token: string,
): { eventId: string; registrationId: string } | null {
	if (
		typeof token !== "string" ||
		!token.startsWith(PREFIX) ||
		token.length > 100
	)
		return null;
	const encoded = token.slice(PREFIX.length);
	const raw = Buffer.from(encoded, "base64url");
	if (raw.length !== 32 + MAC_BYTES) return null;
	// One spelling per link (see pass-token.ts).
	if (raw.toString("base64url") !== encoded) return null;
	const ids = raw.subarray(0, 32);
	if (!timingSafeEqual(raw.subarray(32), mac(master, ids))) return null;
	return {
		eventId: uuid(ids.subarray(0, 16)),
		registrationId: uuid(ids.subarray(16)),
	};
}

/** A ?r= value as a starting rating, or null when it isn't 1 to 5. */
export function startingRating(value: unknown): number | null {
	return typeof value === "string" && /^[1-5]$/.test(value)
		? Number(value)
		: null;
}
