import assert from "node:assert/strict";
import { test } from "node:test";
import {
	CERTIFICATE_CODE,
	newCertificateCode,
	readCertificate,
	signCertificate,
} from "./certificate-token.ts";

const master = Buffer.alloc(32, 7);
const other = Buffer.alloc(32, 8);
const id = "0b6f3c1e-2a4d-4f8e-9c3b-5d7e1f2a3b4c";

test("a signed link reads back to its issue", () => {
	const token = signCertificate(master, id);
	assert.match(token, /^C1\.[A-Za-z0-9_-]{43}$/);
	assert.equal(readCertificate(master, token), id);
	assert.equal(signCertificate(master, id), token, "the same link each time");
});

test("a link from another key, or changed, reads as nothing", () => {
	const token = signCertificate(master, id);
	assert.equal(readCertificate(other, token), null);
	const flipped = `${token.slice(0, 10)}${token[10] === "A" ? "B" : "A"}${token.slice(11)}`;
	assert.equal(readCertificate(master, flipped), null);
	assert.equal(readCertificate(master, token.replace("C1.", "V1.")), null);
	assert.equal(readCertificate(master, `${token}x`), null);
	assert.equal(readCertificate(master, ""), null);
});

test("certificate IDs have their printed shape", () => {
	const seen = new Set<string>();
	for (let i = 0; i < 200; i++) {
		const code = newCertificateCode();
		assert.match(code, CERTIFICATE_CODE);
		seen.add(code);
	}
	assert.ok(seen.size > 195);
});
