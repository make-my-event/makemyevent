import assert from "node:assert/strict";
import { test } from "node:test";
import {
	eventState,
	releases,
	type StateFacts,
	type TicketFacts,
	ticketState,
} from "./registration-state.ts";

const now = new Date("2026-12-01T10:00:00Z");
const open: StateFacts = {
	status: "published",
	startsAt: "2026-12-12T10:30:00Z",
	endsAt: "2026-12-12T14:00:00Z",
	publishedAt: "2026-11-29T10:00:00Z",
	registrationOpensAt: null,
	registrationClosesAt: null,
	registrationPaused: false,
	capacity: 100,
};
const free: TicketFacts = {
	id: "t",
	priceMinor: "0",
	capacity: null,
	waitlistEnabled: false,
	inviteOnly: false,
	closed: false,
};

test("an event's registration state follows its window", () => {
	assert.deepEqual(eventState(open, now), { kind: "open" });
	assert.deepEqual(eventState({ ...open, status: "cancelled" }, now), {
		kind: "cancelled",
	});
	assert.deepEqual(
		eventState({ ...open, registrationOpensAt: "2026-12-02T00:00:00Z" }, now),
		{ kind: "not_open", opensAt: "2026-12-02T00:00:00Z" },
	);
	assert.deepEqual(
		eventState({ ...open, registrationClosesAt: "2026-11-30T00:00:00Z" }, now),
		{ kind: "closed" },
	);
	assert.deepEqual(eventState({ ...open, registrationPaused: true }, now), {
		kind: "paused",
	});
	// Started but not over: registration closed at the start.
	assert.deepEqual(eventState(open, new Date("2026-12-12T11:00:00Z")), {
		kind: "closed",
	});
	assert.deepEqual(eventState(open, new Date("2026-12-12T15:00:00Z")), {
		kind: "ended",
	});
});

test("a ticket's state: closed, invite only and paid come before places", () => {
	const taken = { total: 0, ticket: 0 };
	assert.equal(
		ticketState({ ...free, closed: true }, open, taken).kind,
		"closed",
	);
	assert.equal(
		ticketState({ ...free, inviteOnly: true }, open, taken).kind,
		"invite_only",
	);
	assert.equal(
		ticketState({ ...free, priceMinor: "50000" }, open, taken).kind,
		"paid",
	);
});

test("a ticket with room is available, whichever limit is tighter", () => {
	assert.deepEqual(ticketState(free, open, { total: 50, ticket: 50 }), {
		kind: "available",
		most: 1,
	});
	assert.deepEqual(
		ticketState({ ...free, capacity: 20 }, open, { total: 10, ticket: 20 }),
		{ kind: "full", waitlist: false },
	);
	assert.deepEqual(
		ticketState(free, { capacity: null }, { total: 9000, ticket: 9000 }),
		{ kind: "available", most: 1 },
	);
});

test("group booking: up to its limit, never more than are left", () => {
	const group = { ...free, maxPerPerson: 6 };
	assert.deepEqual(ticketState(group, open, { total: 0, ticket: 0 }), {
		kind: "available",
		most: 6,
	});
	assert.deepEqual(ticketState(group, open, { total: 96, ticket: 0 }), {
		kind: "available",
		most: 4,
	});
	assert.deepEqual(
		ticketState({ ...group, capacity: 10 }, open, { total: 8, ticket: 8 }),
		{ kind: "available", most: 2 },
	);
});

test("a team: room for its smallest size, no waiting list", () => {
	const team = {
		...free,
		capacity: 10,
		waitlistEnabled: true,
		booking: "team" as const,
		maxPerPerson: 4,
		teamMin: 3,
	};
	assert.deepEqual(ticketState(team, open, { total: 0, ticket: 7 }), {
		kind: "available",
		most: 3,
	});
	assert.deepEqual(ticketState(team, open, { total: 0, ticket: 8 }), {
		kind: "full",
		waitlist: false,
	});
});

test("full tickets say whether a waiting list is kept", () => {
	assert.deepEqual(ticketState(free, open, { total: 100, ticket: 3 }), {
		kind: "full",
		waitlist: false,
	});
	assert.deepEqual(
		ticketState({ ...free, capacity: 3, waitlistEnabled: true }, open, {
			total: 3,
			ticket: 3,
		}),
		{ kind: "full", waitlist: true },
	);
});

test("a paid ticket opens once payments are on, and has a waiting list", () => {
	const paid = { ...free, priceMinor: "50000", waitlistEnabled: true };
	const taken = { total: 0, ticket: 0 };
	assert.equal(ticketState(paid, open, taken).kind, "paid");
	assert.equal(ticketState(paid, open, taken, true).kind, "available");
	assert.deepEqual(
		ticketState({ ...paid, capacity: 2 }, open, { total: 2, ticket: 2 }, true),
		{ kind: "full", waitlist: true },
	);
});

test("an event marked completed has ended, whatever the clock says", () => {
	assert.deepEqual(eventState({ ...open, status: "completed" }, now), {
		kind: "ended",
	});
});

test("a ticket outside its own dates can't be chosen", () => {
	const taken = { total: 0, ticket: 0 };
	const dated = (availableFrom: string | null, availableUntil: string | null) =>
		ticketState(
			{ ...free, availableFrom, availableUntil },
			open,
			taken,
			false,
			now,
		);
	assert.deepEqual(dated("2026-12-02T00:00:00Z", null), {
		kind: "upcoming",
		from: "2026-12-02T00:00:00Z",
	});
	assert.deepEqual(dated(null, "2026-12-01T10:00:00Z"), { kind: "ended" });
	assert.deepEqual(dated("2026-11-30T00:00:00Z", "2026-12-02T00:00:00Z"), {
		kind: "available",
		most: 1,
	});
	// Closed by the host wins over its dates.
	assert.deepEqual(
		ticketState(
			{ ...free, closed: true, availableFrom: "2026-12-02T00:00:00Z" },
			open,
			taken,
			false,
			now,
		),
		{ kind: "closed" },
	);
});

test("a ticket releases the next once sold out, closed or past its dates", () => {
	const t = { capacity: 10, closed: false, availableUntil: null };
	assert.equal(releases(t, 9, now), false);
	assert.equal(releases(t, 10, now), true);
	assert.equal(releases({ ...t, closed: true }, 0, now), true);
	assert.equal(
		releases({ ...t, availableUntil: "2026-12-01T09:00:00Z" }, 0, now),
		true,
	);
	assert.equal(
		releases({ ...t, availableUntil: "2026-12-02T09:00:00Z" }, 0, now),
		false,
	);
	// No limit of its own: released only by closing or its dates.
	assert.equal(releases({ ...t, capacity: null }, 500, now), false);
});
