import assert from "node:assert/strict";
import { test } from "node:test";
import type { PublicSubEvent } from "../../../lib/public-event";
import { subEventRow } from "./sub-event-row.ts";

const now = new Date("2027-01-18T04:00:00Z");
const hour = 3_600_000;
const at = (hours: number) =>
	new Date(now.getTime() + hours * hour).toISOString();

function sub(o: Partial<PublicSubEvent> = {}): PublicSubEvent {
	return {
		id: "s1",
		slug: "hackathon",
		title: "Agri-tech hackathon",
		posterPath: null,
		posterAlt: null,
		status: "published",
		format: "offline",
		venueName: "Innovation lab",
		timeZone: "Asia/Kolkata",
		startsAt: at(24),
		endsAt: at(28),
		registrationOpensAt: null,
		registrationClosesAt: null,
		registrationPaused: false,
		publishedAt: at(-48),
		capacity: null,
		currency: "INR",
		tickets: [ticket()],
		...o,
	};
}

function ticket(
	o: Partial<PublicSubEvent["tickets"][number]> = {},
): PublicSubEvent["tickets"][number] {
	return {
		id: "t1",
		priceMinor: "50000",
		capacity: null,
		waitlistEnabled: false,
		inviteOnly: false,
		closed: false,
		booking: "one",
		teamMin: 1,
		maxPerPerson: 1,
		availableFrom: null,
		availableUntil: null,
		released: false,
		...o,
	};
}

const places = (total: number, byTicket: Record<string, number> = {}) => ({
	total,
	byTicket,
});

test("open with room: price and place, no status", () => {
	const row = subEventRow(sub(), places(0), "UTC", now);
	assert.deepEqual(row.status, { kind: "none" });
	assert.equal(row.price, "₹500");
	assert.deepEqual(row.details, ["Innovation lab"]);
});

test("ten or fewer places: how many are left", () => {
	const row = subEventRow(
		sub({ capacity: 30 }),
		places(22, { t1: 22 }),
		"UTC",
		now,
	);
	assert.deepEqual(row.status, { kind: "few", left: 8 });
});

test("full, with and without a waitlist", () => {
	const full = subEventRow(
		sub({ tickets: [ticket({ capacity: 5 })] }),
		places(5, { t1: 5 }),
		"UTC",
		now,
	);
	assert.deepEqual(full.status, { kind: "full", waitlist: false });
	const waiting = subEventRow(
		sub({ tickets: [ticket({ capacity: 5, waitlistEnabled: true })] }),
		places(5, { t1: 5 }),
		"UTC",
		now,
	);
	assert.deepEqual(waiting.status, { kind: "full", waitlist: true });
});

test("running now, ended, cancelled", () => {
	assert.deepEqual(
		subEventRow(sub({ startsAt: at(-1), endsAt: at(2) }), places(0), "UTC", now)
			.status,
		{ kind: "now" },
	);
	assert.deepEqual(
		subEventRow(
			sub({ startsAt: at(-5), endsAt: at(-2) }),
			places(0),
			"UTC",
			now,
		).status,
		{ kind: "ended" },
	);
	assert.deepEqual(
		subEventRow(sub({ status: "cancelled" }), places(0), "UTC", now).status,
		{ kind: "cancelled" },
	);
});

test("registration not open yet, and closed", () => {
	assert.deepEqual(
		subEventRow(sub({ registrationOpensAt: at(3) }), places(0), "UTC", now)
			.status,
		{ kind: "opens", at: at(3) },
	);
	assert.deepEqual(
		subEventRow(sub({ registrationClosesAt: at(-1) }), places(0), "UTC", now)
			.status,
		{ kind: "closed" },
	);
	assert.deepEqual(
		subEventRow(
			sub({ tickets: [ticket({ closed: true })] }),
			places(0),
			"UTC",
			now,
		).status,
		{ kind: "closed" },
	);
});

test("prices: free, from, and invite-only left out", () => {
	assert.equal(
		subEventRow(
			sub({ tickets: [ticket({ priceMinor: "0" })] }),
			places(0),
			"UTC",
			now,
		).price,
		"Free",
	);
	assert.equal(
		subEventRow(
			sub({
				tickets: [
					ticket({ id: "a", priceMinor: "30000" }),
					ticket({ id: "b", priceMinor: "20000" }),
					ticket({ id: "c", priceMinor: "0", inviteOnly: true }),
				],
			}),
			places(0),
			"UTC",
			now,
		).price,
		"From ₹200",
	);
	assert.equal(
		subEventRow(sub({ tickets: [] }), places(0), "UTC", now).price,
		null,
	);
});

test("team size and online in the details", () => {
	const row = subEventRow(
		sub({
			format: "online",
			tickets: [ticket({ booking: "team", teamMin: 2, maxPerPerson: 4 })],
		}),
		places(0),
		"UTC",
		now,
	);
	assert.deepEqual(row.details, ["Online", "Teams of 2–4"]);
});
