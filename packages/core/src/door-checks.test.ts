import assert from "node:assert/strict";
import { test } from "node:test";
import { canShowAtDoor, doorAnswer, doorChecksInput } from "./door-checks.ts";

const a = "0b4f2c9e-6d1a-4c3b-9e8f-1a2b3c4d5e6f";
const b = "1c5a3d0f-7e2b-4d4c-8f9a-2b3c4d5e6f70";
const c = "2d6b4e1a-8f3c-4e5d-9a0b-3c4d5e6f7081";
const d = "3e7c5f2b-9a4d-4f6e-8b1c-4d5e6f708192";

test("only plain answers show at the door", () => {
	assert.equal(canShowAtDoor({ kind: "short_text", core: null }), true);
	assert.equal(canShowAtDoor({ kind: "checkboxes", core: null }), true);
	assert.equal(canShowAtDoor({ kind: "yes_no", core: null }), true);
	for (const kind of ["email", "phone", "file", "consent", "heading", "url"])
		assert.equal(canShowAtDoor({ kind, core: null }), false, kind);
	assert.equal(canShowAtDoor({ kind: "short_text", core: "name" }), false);
});

test("up to three questions, each once", () => {
	assert.equal(
		doorChecksInput.safeParse({ fields: [], confirm: true }).success,
		true,
	);
	assert.equal(
		doorChecksInput.safeParse({ fields: [a, b, c], confirm: false }).success,
		true,
	);
	assert.equal(
		doorChecksInput.safeParse({ fields: [a, b, c, d], confirm: false }).success,
		false,
	);
	assert.equal(
		doorChecksInput.safeParse({ fields: [a, a], confirm: false }).success,
		false,
	);
	assert.equal(
		doorChecksInput.safeParse({ fields: ["nope"], confirm: false }).success,
		false,
	);
});

test("answers read at a glance", () => {
	assert.equal(doorAnswer(""), "Not answered");
	assert.equal(doorAnswer("  IIT   Madras \n"), "IIT Madras");
	const long = doorAnswer("a".repeat(200));
	assert.equal(long.length, 80);
	assert.ok(long.endsWith("…"));
});
