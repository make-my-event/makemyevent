import { createHash, createHmac, randomInt } from "node:crypto";

/**
 * Invite-only tickets' share links and access codes
 * (20261218100000_ticket_invites).
 *
 * A link's token is made from the invite's id with the server's signing key
 * (TICKET_SIGNING_KEY, as passes are), so the team can copy a link again at
 * any time while the database keeps only the token's SHA-256. Changing the
 * key retires every link, as it does every pass.
 *
 * 24 bytes of HMAC, base64url: 32 characters no one guesses.
 */

const TOKEN_BYTES = 24;

export function inviteToken(master: Buffer, inviteId: string): string {
	return createHmac("sha256", master)
		.update(`invite:${inviteId.toLowerCase()}`)
		.digest()
		.subarray(0, TOKEN_BYTES)
		.toString("base64url");
}

/** What the database stores and looks a token up by. */
export function tokenHash(token: string): Buffer {
	return createHash("sha256").update(token, "utf8").digest();
}

/** Letters and digits that can't be misread for each other (no 0/O, 1/I). */
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const CODE_LENGTH = 8;

/** A new access code: 8 characters, about 40 bits. */
export function newAccessCode(): string {
	let code = "";
	for (let i = 0; i < CODE_LENGTH; i++)
		code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
	return code;
}

/** A typed code as stored: capitals and digits, 6 to 32 of them; or null. */
export function cleanCode(typed: string): string | null {
	const code = typed.trim().toUpperCase();
	return /^[A-Z0-9]{6,32}$/.test(code) ? code : null;
}

/** The event page with an invite's ticket open: a share link. */
export function inviteUrl(
	appUrl: string,
	slug: string,
	secret: string,
): string {
	return `${appUrl.replace(/\/$/, "")}/event/${encodeURIComponent(slug)}?invite=${encodeURIComponent(secret)}`;
}
