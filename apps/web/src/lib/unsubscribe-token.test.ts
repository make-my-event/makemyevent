import assert from "node:assert/strict";
import { test } from "node:test";
import { readUnsubscribe, signUnsubscribe } from "./unsubscribe-token.ts";

const MASTER = Buffer.alloc(32, 7);
const EVENT = "0f8fad5b-d9cb-469f-a165-70867728950e";

test("a signed link reads back as its event and the address in lower case", () => {
	const token = signUnsubscribe(MASTER, EVENT, " Asha.Rao@Example.com ");
	assert.deepEqual(readUnsubscribe(MASTER, token), {
		eventId: EVENT,
		address: "asha.rao@example.com",
	});
	assert.equal(token, signUnsubscribe(MASTER, EVENT, "asha.rao@example.com"));
});

test("another key, a changed address or a changed event reads as nothing", () => {
	const token = signUnsubscribe(MASTER, EVENT, "asha@example.com");
	assert.equal(readUnsubscribe(Buffer.alloc(32, 8), token), null);
	const raw = Buffer.from(token.slice(3), "base64url");
	const swapped = Buffer.concat([
		raw.subarray(0, 32),
		Buffer.from("ravi@example.com"),
	]);
	assert.equal(
		readUnsubscribe(MASTER, `U1.${swapped.toString("base64url")}`),
		null,
	);
	raw[0] = (raw[0] ?? 0) ^ 1;
	assert.equal(
		readUnsubscribe(MASTER, `U1.${raw.toString("base64url")}`),
		null,
	);
});

test("junk reads as nothing", () => {
	for (const junk of ["", "U1.", "U1.abc", "C1.xyz", "U1.===", "x".repeat(700)])
		assert.equal(readUnsubscribe(MASTER, junk), null);
});
