import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { decryptSecret, encryptSecret, fingerprint } from "./payout-crypto.ts";

const key = randomBytes(32);

test("round trip", () => {
	const sealed = encryptSecret(key, "destination", "123456789012");
	assert.match(sealed, /^p1\./);
	assert.equal(decryptSecret(key, "destination", sealed), "123456789012");
});

test("never the same ciphertext twice", () => {
	assert.notEqual(
		encryptSecret(key, "pan", "ABCDE1234F"),
		encryptSecret(key, "pan", "ABCDE1234F"),
	);
});

test("a changed byte, another key or another kind reads as nothing", () => {
	const sealed = encryptSecret(key, "pan", "ABCDE1234F");
	const [prefix, nonce, body, tag] = sealed.split(".");
	const flipped = Buffer.from(body ?? "", "base64url");
	flipped[0] = (flipped[0] ?? 0) ^ 1;
	assert.equal(
		decryptSecret(
			key,
			"pan",
			[prefix, nonce, flipped.toString("base64url"), tag].join("."),
		),
		null,
	);
	assert.equal(decryptSecret(randomBytes(32), "pan", sealed), null);
	assert.equal(decryptSecret(key, "destination", sealed), null);
	assert.equal(decryptSecret(key, "pan", "garbage"), null);
});

test("fingerprints: stable, 43 characters, keyed", () => {
	const a = fingerprint(key, "upi:asha@okhdfcbank");
	assert.equal(a, fingerprint(key, "upi:asha@okhdfcbank"));
	assert.match(a, /^[A-Za-z0-9_-]{43}$/);
	assert.notEqual(a, fingerprint(randomBytes(32), "upi:asha@okhdfcbank"));
});
