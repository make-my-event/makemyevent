import { createHash, randomBytes } from "node:crypto";

/**
 * A ticket transfer's link (20261218140000_ticket_transfers): 32 random
 * bytes, base64url, emailed to the new person and never stored. The
 * database keeps its SHA-256, and is asked by it in hex, so the token itself
 * never reaches a query or a log.
 */

const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export function newTransferToken(): { token: string; hash: string } {
	const token = randomBytes(32).toString("base64url");
	return { token, hash: transferHash(token) as string };
}

/** The hash the database looks a token up by; null for anything malformed. */
export function transferHash(token: string): string | null {
	if (!TOKEN.test(token)) return null;
	return createHash("sha256").update(token, "utf8").digest("hex");
}
