import {
	createCipheriv,
	createDecipheriv,
	createHmac,
	hkdfSync,
	randomBytes,
} from "node:crypto";

/**
 * Bank account numbers, UPI IDs and PAN, and organizations' mail server
 * logins (Custom mail, kind "smtp"), are encrypted here before they reach
 * the database, so a copy of the database alone reveals none of
 * them. AES-256-GCM with a fresh 12-byte nonce each time; the kind of
 * value is bound in as associated data, so a PAN's ciphertext can never be
 * passed off as a destination's.
 *
 *   p1.<nonce>.<ciphertext>.<tag>     each part base64url
 *
 * A destination's fingerprint is HMAC-SHA256 under a key derived for that
 * use alone: the same account always gives the same fingerprint, so the
 * database can tell a withdrawal is going somewhere new without ever
 * seeing where.
 *
 * The master key is PAYOUT_ENCRYPTION_KEY, 32 random bytes in base64, in
 * the server's environment only. Losing it loses every stored detail;
 * people would enter them again.
 */

export type SecretKind = "destination" | "pan" | "smtp";

const PREFIX = "p1.";

function derive(master: Buffer, use: string): Buffer {
	return Buffer.from(hkdfSync("sha256", master, Buffer.alloc(0), use, 32));
}

export function encryptSecret(
	master: Buffer,
	kind: SecretKind,
	plaintext: string,
): string {
	const nonce = randomBytes(12);
	const cipher = createCipheriv(
		"aes-256-gcm",
		derive(master, "payout-encryption"),
		nonce,
	);
	cipher.setAAD(Buffer.from(kind));
	const body = Buffer.concat([
		cipher.update(plaintext, "utf8"),
		cipher.final(),
	]);
	return (
		PREFIX +
		[nonce, body, cipher.getAuthTag()]
			.map((b) => b.toString("base64url"))
			.join(".")
	);
}

/** The plaintext, or null for anything this key didn't write as this kind. */
export function decryptSecret(
	master: Buffer,
	kind: SecretKind,
	sealed: string,
): string | null {
	if (!sealed.startsWith(PREFIX)) return null;
	const parts = sealed.slice(PREFIX.length).split(".");
	if (parts.length !== 3) return null;
	const [nonce, body, tag] = parts.map((p) => Buffer.from(p, "base64url"));
	if (!nonce || !body || !tag || nonce.length !== 12 || tag.length !== 16)
		return null;
	try {
		const decipher = createDecipheriv(
			"aes-256-gcm",
			derive(master, "payout-encryption"),
			nonce,
		);
		decipher.setAAD(Buffer.from(kind));
		decipher.setAuthTag(tag);
		return Buffer.concat([decipher.update(body), decipher.final()]).toString(
			"utf8",
		);
	} catch {
		return null;
	}
}

/** 43 base64url characters; the same destination, the same fingerprint. */
export function fingerprint(master: Buffer, destinationKey: string): string {
	return createHmac("sha256", derive(master, "payout-fingerprint"))
		.update(destinationKey)
		.digest("base64url");
}

/** The master key, or null when it isn't set (payouts then say so). */
export function payoutKey(): Buffer | null {
	const text = process.env.PAYOUT_ENCRYPTION_KEY;
	if (!text) return null;
	const key = Buffer.from(text, "base64");
	return key.length === 32 ? key : null;
}
