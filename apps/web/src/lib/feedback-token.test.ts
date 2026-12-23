import assert from "node:assert/strict";
import { test } from "node:test";
import {
	readFeedback,
	signFeedback,
	startingRating,
} from "./feedback-token.ts";

const MASTER = Buffer.alloc(32, 7);
const EVENT = "0f8fad5b-d9cb-469f-a165-70867728950e";
const REG = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const OTHER = "16fd2706-8baf-433b-82eb-8c7fada847da";

test("a signed link reads back as its event and registration", () => {
	const token = signFeedback(MASTER, EVENT, REG);
	assert.deepEqual(readFeedback(MASTER, token), {
		eventId: EVENT,
		registrationId: REG,
	});
	assert.equal(token, signFeedback(MASTER, EVENT, REG));
});

test("another key or a swapped guest reads as nothing", () => {
	const token = signFeedback(MASTER, EVENT, REG);
	assert.equal(readFeedback(Buffer.alloc(32, 8), token), null);
	const raw = Buffer.from(token.slice(3), "base64url");
	const swapped = Buffer.concat([
		raw.subarray(0, 16),
		Buffer.from(OTHER.replace(/-/g, ""), "hex"),
		raw.subarray(32),
	]);
	assert.equal(
		readFeedback(MASTER, `F1.${swapped.toString("base64url")}`),
		null,
	);
});

test("an unsubscribe-shaped or junk link reads as nothing", () => {
	for (const junk of ["", "F1.", "F1.abc", "U1.abc", "F1.===", "x".repeat(200)])
		assert.equal(readFeedback(MASTER, junk), null);
});

test("only 1 to 5 is a starting rating", () => {
	assert.equal(startingRating("4"), 4);
	for (const bad of [undefined, "", "0", "6", "4.5", "44", ["4"]])
		assert.equal(startingRating(bad), null);
});
