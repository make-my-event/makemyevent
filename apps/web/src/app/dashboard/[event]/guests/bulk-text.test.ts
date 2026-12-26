import assert from "node:assert/strict";
import { test } from "node:test";
import {
	type Arrival,
	arrivalPlan,
	arrivalTime,
	passesText,
	placesText,
	reviewText,
} from "./bulk-text.ts";

const none = { done: 0, paid: 0, already: 0, failed: [], unemailed: 0 };

test("cancel reports paid guests left for Finance", () => {
	const r = placesText("cancel", { ...none, done: 3, paid: 2 });
	assert.equal(r.tone, "ok");
	assert.equal(
		r.text,
		"Cancelled 3 guests. 2 paid guests were left as they are: refund them on Finance.",
	);
});

test("only paid guests selected is a warning, not a success", () => {
	const r = placesText("cancel", { ...none, paid: 1 });
	assert.equal(r.tone, "error");
	assert.match(r.text, /^1 paid guest was left/);
});

test("give names who had no room, capped at three", () => {
	const failed = ["A", "B", "C", "D"].map((name) => ({
		name,
		reason: "no place free on their ticket",
	}));
	const r = placesText("give", { ...none, done: 1, failed });
	assert.equal(r.tone, "error");
	assert.match(r.text, /^Gave 1 guest a place\./);
	assert.match(r.text, /and 1 more\.$/);
});

test("nothing to do says so", () => {
	assert.equal(placesText("give", none).text, "Nothing to change.");
	assert.equal(
		placesText("cancel", { ...none, already: 2 }).text,
		"2 guests already cancelled.",
	);
});

test("passes count sends and skips", () => {
	const r = passesText({
		sent: 4,
		skipped: [{ name: "Mira", reason: "emailed less than a minute ago" }],
		failed: [],
	});
	assert.equal(r.tone, "ok");
	assert.equal(
		r.text,
		"Emailed 4 passes. Skipped: Mira (emailed less than a minute ago).",
	);
	assert.equal(passesText({ sent: 0, skipped: [], failed: [] }).tone, "error");
});

// On this device's clock, for the tests.
const local = (day: string, time: string) => new Date(`${day}T${time}:00`);

test("arrival times: presets, a picked day and time, none in the future", () => {
	const now = new Date(2026, 11, 16, 20, 30);
	const today = "2026-12-16";
	const at = (choice: Arrival, day = today, time = "") =>
		arrivalTime(choice, { day, time }, now, today, local);
	assert.deepEqual(at("now"), {
		at: null,
		hint: "Recorded as arriving now.",
		error: false,
	});
	assert.equal(at("15").at?.getTime(), now.getTime() - 15 * 60_000);
	assert.equal(at("60").hint, "Recorded as arriving an hour ago.");
	const picked = at("pick", today, "19:05");
	assert.equal(picked.at?.getHours(), 19);
	assert.equal(picked.hint, "Recorded as arriving at 19:05 today.");
	assert.equal(
		at("pick", "2026-12-12", "18:00").hint,
		"Recorded as arriving Sat, Dec 12 at 18:00.",
	);
	assert.equal(at("pick", today, "21:00").error, true);
	assert.equal(at("pick", today, "").error, true);
	assert.equal(
		arrivalTime(
			"pick",
			{ day: "2026-12-11", time: "18:00" },
			now,
			today,
			local,
			["2026-12-12", "2026-12-13"],
		).hint,
		"Choose a time from Sat, Dec 12 to Sun, Dec 13, the days of the event.",
	);
});

test("arrival plan: during, before and after the event's days", () => {
	assert.deepEqual(arrivalPlan("2026-12-16", null), {
		when: "live",
		days: ["2026-12-16"],
	});
	assert.deepEqual(
		arrivalPlan("2026-12-16", { first: "2026-12-20", last: "2026-12-21" }),
		{ when: "before", days: [] },
	);
	assert.deepEqual(
		arrivalPlan("2026-12-16", { first: "2026-12-15", last: "2026-12-17" }),
		{ when: "live", days: ["2026-12-15", "2026-12-16"] },
	);
	assert.deepEqual(
		arrivalPlan("2026-12-16", { first: "2026-12-12", last: "2026-12-13" }),
		{ when: "after", days: ["2026-12-12", "2026-12-13"] },
	);
});

test("review says who was accepted, and who couldn't be", () => {
	assert.deepEqual(
		reviewText(true, {
			done: 2,
			skipped: 1,
			failed: [{ name: "Ravi", reason: "This ticket is full" }],
			unemailed: 0,
		}),
		{
			tone: "error",
			text: "Accepted 2 guests. 1 guest wasn't waiting for approval. Not changed: Ravi (This ticket is full).",
		},
	);
	assert.deepEqual(
		reviewText(false, { done: 1, skipped: 0, failed: [], unemailed: 0 }),
		{ tone: "ok", text: "Rejected 1 guest." },
	);
	assert.equal(
		reviewText(true, { done: 0, skipped: 0, failed: [], unemailed: 0 }).text,
		"Nothing to change.",
	);
});
