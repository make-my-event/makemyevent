import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import { signPass, signView } from "./pass-token.ts";
import { readOrder, signOrder } from "./order-token.ts";

const master = randomBytes(32);

test("an order link reads back as its order, and fits a return URL", () => {
	const id = randomUUID();
	const token = signOrder(master, id);
	assert.equal(readOrder(master, token), id);
	assert.ok(token.length <= 50);
});

test("another key, a changed byte, or a ticket's link reads as nothing", () => {
	const id = randomUUID();
	const token = signOrder(master, id);
	assert.equal(readOrder(randomBytes(32), token), null);
	// Every other last character: one that changes the MAC, and ones that
	// only change the spare bits, which must not make a second valid link.
	const alphabet =
		"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
	for (const last of alphabet.replace(token.at(-1) ?? "", ""))
		assert.equal(readOrder(master, token.slice(0, -1) + last), null);
	assert.equal(readOrder(master, `O1.${id}`), null);
	assert.equal(readOrder(master, ""), null);
	const claims = { eventId: randomUUID(), registrationId: id, version: 1 };
	assert.equal(readOrder(master, signView(master, claims)), null);
	assert.equal(readOrder(master, signPass(master, claims)), null);
});
