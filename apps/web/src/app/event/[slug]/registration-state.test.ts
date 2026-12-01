import assert from "node:assert/strict";
import { test } from "node:test";
import {
	eventState,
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
	});
	assert.deepEqual(
		ticketState({ ...free, capacity: 20 }, open, { total: 10, ticket: 20 }),
		{ kind: "full", waitlist: false },
	);
	assert.deepEqual(
		ticketState(free, { capacity: null }, { total: 9000, ticket: 9000 }),
		{ kind: "available" },
	);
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

test("a paid ticket opens once payments are on, with no waiting list", () => {
	const paid = { ...free, priceMinor: "50000", waitlistEnabled: true };
	const taken = { total: 0, ticket: 0 };
	assert.equal(ticketState(paid, open, taken).kind, "paid");
	assert.equal(ticketState(paid, open, taken, true).kind, "available");
	assert.deepEqual(
		ticketState({ ...paid, capacity: 2 }, open, { total: 2, ticket: 2 }, true),
		{ kind: "full", waitlist: false },
	);
});
