import assert from "node:assert/strict";
import { test } from "node:test";
import type { StateFacts } from "../event/[slug]/registration-state.ts";
import { availability, type CardTicket, priceText } from "./card-state.ts";

const now = new Date("2026-12-03T10:00:00Z");
const event: StateFacts = {
	status: "published",
	startsAt: "2026-12-20T12:00:00Z",
	endsAt: "2026-12-20T16:00:00Z",
	publishedAt: "2026-11-01T00:00:00Z",
	registrationOpensAt: null,
	registrationClosesAt: null,
	registrationPaused: false,
	capacity: null,
};
const ticket = (over: Partial<CardTicket> = {}): CardTicket => ({
	priceMinor: "0",
	capacity: null,
	waitlistEnabled: false,
	inviteOnly: false,
	closed: false,
	taken: 0,
	...over,
});
const say = (e: StateFacts, tickets: CardTicket[]) =>
	availability(e, tickets, now, "Asia/Kolkata").label;

test("open, few left and sold out, on whichever limit binds", () => {
	assert.equal(say(event, [ticket()]), "Open");
	assert.equal(
		say({ ...event, capacity: 100 }, [ticket({ taken: 89 })]),
		"Open",
	);
	assert.equal(
		say({ ...event, capacity: 100 }, [ticket({ taken: 90 })]),
		"Few left",
	);
	assert.equal(
		say({ ...event, capacity: 100 }, [ticket({ taken: 100 })]),
		"Sold out",
	);
	// The tickets' own limits bind before a roomy event's.
	assert.equal(
		say({ ...event, capacity: 500 }, [
			ticket({ capacity: 20, taken: 19 }),
			ticket({ capacity: 20, taken: 20 }),
		]),
		"Few left",
	);
	// One ticket without a limit: places never run short on tickets.
	assert.equal(
		say(event, [ticket({ capacity: 10, taken: 10 }), ticket()]),
		"Open",
	);
});

test("a full ticket with a waiting list says so", () => {
	assert.equal(
		say(event, [ticket({ capacity: 5, taken: 5, waitlistEnabled: true })]),
		"Waiting list",
	);
	// A paid ticket's list too: joined free, paid for when a place is offered.
	assert.equal(
		say(event, [
			ticket({
				capacity: 5,
				taken: 5,
				waitlistEnabled: true,
				priceMinor: "50000",
			}),
		]),
		"Waiting list",
	);
});

test("not open now", () => {
	assert.equal(
		say({ ...event, registrationPaused: true }, [ticket()]),
		"Registration closed",
	);
	assert.equal(say(event, [ticket({ inviteOnly: true })]), "Invite only");
	assert.equal(say(event, [ticket({ closed: true })]), "Registration closed");
	assert.equal(
		say({ ...event, registrationOpensAt: "2026-12-10T04:30:00Z" }, [ticket()]),
		"Opens 10 Dec",
	);
	assert.equal(
		say({ ...event, startsAt: "2026-11-01T10:00:00Z", endsAt: null }, [
			ticket(),
		]),
		"Ended",
	);
	assert.equal(say({ ...event, status: "cancelled" }, [ticket()]), "Cancelled");
});

test("price over the tickets a guest can pick", () => {
	assert.equal(priceText([], "INR"), "");
	assert.equal(priceText([ticket()], "INR"), "Free");
	assert.equal(priceText([ticket({ priceMinor: "35000" })], "INR"), "₹350");
	assert.equal(
		priceText(
			[ticket({ priceMinor: "35000" }), ticket({ priceMinor: "15050" })],
			"INR",
		),
		"From ₹150.50",
	);
	assert.equal(
		priceText([ticket(), ticket({ priceMinor: "20000" })], "INR"),
		"From free",
	);
	// Invite-only and closed tickets aren't on offer.
	assert.equal(
		priceText(
			[
				ticket({ priceMinor: "20000" }),
				ticket({ inviteOnly: true }),
				ticket({ closed: true }),
			],
			"INR",
		),
		"₹200",
	);
	// Nothing open: still shows what it cost.
	assert.equal(
		priceText([ticket({ priceMinor: "20000", closed: true })], "INR"),
		"₹200",
	);
});
