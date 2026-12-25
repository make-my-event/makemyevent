import assert from "node:assert/strict";
import { test } from "node:test";
import { AFTER_END_MS, dueAt, eventOver } from "./after-event.ts";

const startsAt = new Date("2026-12-20T10:00:00Z");
const endsAt = new Date("2026-12-20T18:00:00Z");
const event = { startsAt, endsAt };

test("the event is over at its end, or its start without one", () => {
	assert.deepEqual(eventOver(event), endsAt);
	assert.deepEqual(eventOver({ startsAt, endsAt: null }), startsAt);
	assert.equal(eventOver({ startsAt: null, endsAt: null }), null);
});

test("after the end goes two hours after it", () => {
	assert.deepEqual(
		dueAt({ sendMode: "after_end", sendAt: null }, event),
		new Date(endsAt.getTime() + AFTER_END_MS),
	);
});

test("a chosen time after the end is kept", () => {
	const at = new Date("2026-12-21T09:00:00Z");
	assert.deepEqual(dueAt({ sendMode: "at", sendAt: at }, event), at);
});

test("a chosen time before the end waits for the end", () => {
	const at = new Date("2026-12-20T12:00:00Z");
	assert.deepEqual(dueAt({ sendMode: "at", sendAt: at }, event), endsAt);
});

test("nothing is due without a send mode or an event date", () => {
	assert.equal(dueAt({ sendMode: null, sendAt: null }, event), null);
	assert.equal(
		dueAt(
			{ sendMode: "at", sendAt: new Date() },
			{ startsAt: null, endsAt: null },
		),
		null,
	);
});
