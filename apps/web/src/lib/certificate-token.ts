import { createHmac, randomInt, timingSafeEqual } from "node:crypto";

/**
 * A certificate's link and its ID.
 *
 * The link names the issued certificate and proves the server made it, so a
 * guessed id opens nothing (CLAUDE.md: signed tokens, never raw ids):
 *
 *   C1.<base64url: issue id (16 bytes) · MAC (16)>
 *
 * The key is HMAC(master, "certificate"), so the master key never signs a
 * link itself and a pass or ticket link can't be read as one. The link
 * isn't stored: the same issue always signs to the same link, so it can be
 * emailed again. Revoking is recorded on the issue, which the page reads.
 *
 * The ID is printed on the certificate and read aloud or typed by whoever
 * checks it, so it is short and unambiguous: "MME-C-" and 8 characters of
 * Crockford's base 32 (no I, L, O or U), 40 random bits.
 *
 * Pure: the master key is passed in, so it can be tested without one.
 */

const PREFIX = "C1.";
const MAC_BYTES = 16;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function key(master: Buffer): Buffer {
	return createHmac("sha256", master).update("certificate").digest();
}

function mac(master: Buffer, body: Buffer): Buffer {
	return createHmac("sha256", key(master))
		.update(body)
		.digest()
		.subarray(0, MAC_BYTES);
}

/** The guest's link to one issued certificate. */
export function signCertificate(master: Buffer, issueId: string): string {
	if (!UUID.test(issueId)) throw new Error("Not a uuid");
	const body = Buffer.from(issueId.replace(/-/g, ""), "hex");
	return (
		PREFIX + Buffer.concat([body, mac(master, body)]).toString("base64url")
	);
}

/** The issue id, if the server signed this link; null for anything else. */
export function readCertificate(master: Buffer, token: string): string | null {
	if (
		typeof token !== "string" ||
		!token.startsWith(PREFIX) ||
		token.length > 80
	)
		return null;
	const encoded = token.slice(PREFIX.length);
	const raw = Buffer.from(encoded, "base64url");
	if (raw.length !== 16 + MAC_BYTES) return null;
	// One spelling per link (see pass-token.ts).
	if (raw.toString("base64url") !== encoded) return null;
	const body = raw.subarray(0, 16);
	if (!timingSafeEqual(raw.subarray(16), mac(master, body))) return null;
	const hex = body.toString("hex");
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** A new certificate ID: "MME-C-7K2Q-9F4B". The database keeps it unique. */
export function newCertificateCode(): string {
	let out = "";
	for (let i = 0; i < 8; i++) out += CROCKFORD[randomInt(32)];
	return `MME-C-${out.slice(0, 4)}-${out.slice(4)}`;
}

export const CERTIFICATE_CODE =
	/^MME-C-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;
