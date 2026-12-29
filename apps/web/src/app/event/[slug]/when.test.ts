import assert from "node:assert/strict";
import { test } from "node:test";
import { cardWhen, eventWhen, shortWhen } from "./when.ts";

const now = new Date("2026-11-29T10:00:00Z");
const ist = "Asia/Kolkata";

test("one morning: the day, then both times sharing am", () => {
	const when = eventWhen(
		"2026-11-30T01:30:00Z",
		"2026-11-30T02:30:00Z",
		ist,
		now,
	);
	assert.equal(when.day, "Mon, 30 Nov");
	assert.equal(when.time, "7:00 – 8:00 am");
	assert.equal(when.zone, "GMT+5:30");
});

test("across noon, each time keeps its half of the day", () => {
	const when = eventWhen(
		"2026-11-30T05:30:00Z",
		"2026-11-30T07:30:00Z",
		ist,
		now,
	);
	assert.equal(when.time, "11:00 am – 1:00 pm");
});

test("over several days, the day cell holds the range", () => {
	const when = eventWhen(
		"2026-11-30T03:30:00Z",
		"2026-12-02T14:30:00Z",
		ist,
		now,
	);
	assert.equal(when.day, "30 Nov – 2 Dec");
	assert.equal(when.time, "9:00 am – 8:00 pm");
});

test("next year says which", () => {
	const when = eventWhen("2027-01-05T03:30:00Z", null, ist, now);
	assert.equal(when.day, "Tue, 5 Jan 2027");
	assert.equal(when.time, "9:00 am");
});

test("registration opening time", () => {
	assert.equal(shortWhen("2026-12-02T04:30:00Z", ist), "2 Dec, 10:00 am");
});

test("directory card: today, tomorrow, a later day, and on now", () => {
	const now = new Date("2026-12-29T06:00:00Z"); // 11:30 am in India
	const zone = "Asia/Kolkata";
	assert.equal(
		cardWhen("2026-12-29T10:01:00Z", null, zone, now),
		"Today, 3:31 pm",
	);
	assert.equal(
		cardWhen("2026-12-30T12:30:00Z", null, zone, now),
		"Tomorrow, 6:00 pm",
	);
	assert.equal(
		cardWhen("2027-02-06T04:00:00Z", null, zone, now),
		"Sat 6 Feb 2027, 9:30 am",
	);
	assert.equal(
		cardWhen("2026-12-28T04:00:00Z", "2026-12-30T12:00:00Z", zone, now),
		"On now, until 30 Dec",
	);
});
