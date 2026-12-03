import assert from "node:assert/strict";
import { test } from "node:test";
import { dayGroupOf, groupByDay } from "./day-groups.ts";

// Thursday 3 December 2026, 15:30 in Kochi.
const now = new Date("2026-12-03T10:00:00Z");
const ist = "Asia/Kolkata";
const at = (iso: string) => dayGroupOf(iso, ist, now);

test("today, including one already under way", () => {
	assert.equal(at("2026-12-03T13:00:00Z"), "today");
	assert.equal(at("2026-12-01T04:00:00Z"), "today");
	// 11:30 pm in Kochi is still the 3rd there.
	assert.equal(at("2026-12-03T18:00:00Z"), "today");
});

test("this week runs to Sunday, then this month, then later", () => {
	assert.equal(at("2026-12-04T04:00:00Z"), "week");
	assert.equal(at("2026-12-06T12:00:00Z"), "week");
	assert.equal(at("2026-12-07T04:00:00Z"), "month");
	assert.equal(at("2026-12-31T12:00:00Z"), "month");
	assert.equal(at("2027-01-01T04:00:00Z"), "later");
});

test("the day is the event's own: 1 am on the 4th in Kochi is the 3rd in UTC", () => {
	assert.equal(dayGroupOf("2026-12-03T19:30:00Z", ist, now), "week");
	assert.equal(dayGroupOf("2026-12-03T19:30:00Z", "UTC", now), "today");
});

test("a week that runs into next month stays this week", () => {
	const friday = new Date("2027-01-29T06:00:00Z");
	assert.equal(dayGroupOf("2027-01-31T06:00:00Z", ist, friday), "week");
	assert.equal(dayGroupOf("2027-02-01T06:00:00Z", ist, friday), "later");
});

test("on a Sunday, this week is only today", () => {
	const sunday = new Date("2026-12-06T06:00:00Z");
	assert.equal(dayGroupOf("2026-12-07T06:00:00Z", ist, sunday), "month");
});

test("runs follow the list's order", () => {
	const e = (startsAt: string) => ({ startsAt, timeZone: ist });
	const runs = groupByDay(
		[
			e("2026-12-03T12:00:00Z"),
			e("2026-12-05T12:00:00Z"),
			e("2026-12-06T12:00:00Z"),
			e("2027-02-01T12:00:00Z"),
		],
		now,
	);
	assert.deepEqual(
		runs.map((r) => [r.group, r.events.length]),
		[
			["today", 1],
			["week", 2],
			["later", 1],
		],
	);
});
