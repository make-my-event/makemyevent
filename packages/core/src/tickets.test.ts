import assert from "node:assert/strict";
import { test } from "node:test";
import { checkTicket, type TicketInput, ticketStatus } from "./tickets.ts";

const form = (over: Partial<TicketInput> = {}): TicketInput => ({
	name: " General ",
	description: "",
	capped: false,
	capacity: "",
	booking: "one",
	limitPerPerson: false,
	maxPerPerson: "",
	teamMin: "",
	teamMax: "",
	inviteOnly: false,
	multiDay: true,
	days: [],
	transferable: false,
	waitlist: false,
	waitlistAfterOn: false,
	waitlistAfter: "",
	waitlistAuto: true,
	offerHours: "24",
	paid: false,
	price: "",
	feeOnGuest: true,
	scheduled: false,
	availableFrom: "",
	availableUntil: "",
	hideUnavailable: false,
	needsApproval: false,
	...over,
});
const days = ["2026-12-10", "2026-12-11", "2026-12-12"];
const context: {
	eventCapacity: number | null;
	eventDays: string[];
	sold: number;
	timeZone: string | null;
} = { eventCapacity: 250, eventDays: days, sold: 0, timeZone: "Asia/Kolkata" };
const field = (input: TicketInput, c = context) => {
	const r = checkTicket(input, c);
	return r.ok ? "ok" : r.field;
};

test("a plain ticket shares the event's places", () => {
	const r = checkTicket(form(), context);
	assert.ok(r.ok);
	assert.equal(r.values.name, "General");
	assert.equal(r.values.capacity, null);
	assert.equal(r.values.maxPerPerson, null);
	assert.deepEqual(r.values.days, []);
});

test("a ticket's places fit inside the event's, and above those sold", () => {
	assert.equal(field(form({ capped: true, capacity: "250" })), "ok");
	assert.equal(field(form({ capped: true, capacity: "251" })), "capacity");
	assert.equal(field(form({ capped: true, capacity: "0" })), "capacity");
	assert.equal(field(form({ capped: true, capacity: "1.5" })), "capacity");
	assert.equal(
		field(form({ capped: true, capacity: "10" }), { ...context, sold: 11 }),
		"capacity",
	);
	// No event limit: any whole number.
	assert.equal(
		field(form({ capped: true, capacity: "5000" }), {
			...context,
			eventCapacity: null,
		}),
		"ok",
	);
	// Off: the number typed is ignored.
	assert.equal(field(form({ capped: false, capacity: "9999" })), "ok");
});

test("group booking: 2 or more, within the ticket's places", () => {
	assert.equal(
		field(form({ booking: "group", limitPerPerson: true, maxPerPerson: "4" })),
		"ok",
	);
	assert.equal(
		field(
			form({
				capped: true,
				capacity: "3",
				booking: "group",
				limitPerPerson: true,
				maxPerPerson: "4",
			}),
		),
		"maxPerPerson",
	);
	assert.equal(
		field(form({ booking: "group", limitPerPerson: true, maxPerPerson: "51" })),
		"maxPerPerson",
	);
	assert.equal(
		field(form({ booking: "group", limitPerPerson: true, maxPerPerson: "" })),
		"maxPerPerson",
	);
	// A group is two or more.
	assert.equal(
		field(form({ booking: "group", limitPerPerson: true, maxPerPerson: "1" })),
		"maxPerPerson",
	);
	assert.equal(
		field(form({ booking: "group", limitPerPerson: true, maxPerPerson: "2" })),
		"ok",
	);
});

test("days: only the event's, and all of them is the same as none", () => {
	const some = checkTicket(
		form({ days: ["2026-12-11", "2026-12-11"] }),
		context,
	);
	assert.ok(some.ok && some.values.days.join() === "2026-12-11");
	const all = checkTicket(form({ days }), context);
	assert.ok(all.ok && all.values.days.length === 0);
	assert.equal(field(form({ days: ["2026-12-13"] })), "days");
	// One entry: days don't apply.
	const once = checkTicket(
		form({ multiDay: false, days: ["2026-12-11"] }),
		context,
	);
	assert.ok(once.ok && once.values.days.length === 0);
});

test("names and descriptions", () => {
	assert.equal(field(form({ name: "   " })), "name");
	assert.equal(field(form({ name: "x".repeat(81) })), "name");
	assert.equal(field(form({ description: "x".repeat(501) })), "description");
});

test("what a ticket shows", () => {
	const event = { capacity: 250, registered: 10 };
	assert.equal(
		ticketStatus({ closedAt: null, capacity: null, registered: 10 }, event),
		"on_sale",
	);
	assert.equal(
		ticketStatus({ closedAt: null, capacity: 10, registered: 10 }, event),
		"sold_out",
	);
	assert.equal(
		ticketStatus(
			{ closedAt: "2026-01-01", capacity: 10, registered: 10 },
			event,
		),
		"closed",
	);
	assert.equal(
		ticketStatus(
			{ closedAt: null, capacity: null, registered: 5 },
			{ capacity: 10, registered: 10 },
		),
		"sold_out",
	);
});

test("a paid ticket's price: ₹10 to ₹10,00,000, in paise", () => {
	const paid = (price: string) =>
		checkTicket(form({ paid: true, price }), context);
	const ok = paid("499.50");
	assert.ok(ok.ok && ok.values.priceMinor === 49_950n);
	assert.ok(ok.ok && ok.values.feePaidBy === "guest");
	for (const bad of ["", "9.99", "0", "abc", "10000000.01", "-20"])
		assert.equal(field(form({ paid: true, price: bad })), "price", bad);
	const absorbed = checkTicket(
		form({ paid: true, price: "10", feeOnGuest: false }),
		context,
	);
	assert.ok(absorbed.ok && absorbed.values.feePaidBy === "organizer");
	// Off, the price typed is kept in the form but the ticket is free.
	const free = checkTicket(form({ paid: false, price: "500" }), context);
	assert.ok(free.ok && free.values.priceMinor === 0n);
});

test("a group without a limit books up to the places left", () => {
	const r = checkTicket(form({ booking: "group" }), context);
	assert.ok(r.ok);
	assert.equal(r.values.booking, "group");
	assert.equal(r.values.maxPerPerson, null);
	assert.equal(
		field(form({ booking: "group", capped: true, capacity: "1" })),
		"maxPerPerson",
	);
});

test("a limit typed on a one-place ticket is not kept", () => {
	const r = checkTicket(
		form({ limitPerPerson: true, maxPerPerson: "4" }),
		context,
	);
	assert.ok(r.ok);
	assert.equal(r.values.maxPerPerson, null);
});

test("a team is between its smallest and largest size", () => {
	const team = (teamMin: string, teamMax: string, over = {}) =>
		form({ booking: "team", teamMin, teamMax, ...over });
	const r = checkTicket(team("2", "4"), context);
	assert.ok(r.ok);
	assert.equal(r.values.teamMin, 2);
	assert.equal(r.values.teamMax, 4);
	assert.equal(r.values.maxPerPerson, null);
	assert.equal(field(team("1", "4")), "ok");
	assert.equal(field(team("3", "3")), "ok");
	assert.equal(field(team("5", "4")), "teamMin");
	assert.equal(field(team("0", "4")), "teamMin");
	assert.equal(field(team("", "4")), "teamMin");
	assert.equal(field(team("1", "1")), "teamMax");
	assert.equal(field(team("2", "51")), "teamMax");
	assert.equal(
		field(team("2", "6", { capped: true, capacity: "5" })),
		"teamMax",
	);
});

test("a ticket's dates are read on the event's clock", () => {
	const r = checkTicket(
		form({
			scheduled: true,
			availableFrom: "2026-12-01T10:00",
			availableUntil: "",
			hideUnavailable: true,
		}),
		context,
	);
	assert.ok(r.ok);
	assert.equal(
		r.values.availableFrom?.toISOString(),
		"2026-12-01T04:30:00.000Z",
	);
	assert.equal(r.values.availableUntil, null);
	assert.equal(r.values.hideUnavailable, true);
});

test("a ticket's dates: one at least, in order, and kept only when on", () => {
	const dated = (availableFrom: string, availableUntil: string) =>
		form({ scheduled: true, availableFrom, availableUntil });
	assert.equal(field(dated("", "")), "availableFrom");
	assert.equal(
		field(dated("2026-12-02T10:00", "2026-12-01T10:00")),
		"availableUntil",
	);
	assert.equal(
		field(dated("2026-12-01T10:00", "2026-12-01T10:00")),
		"availableUntil",
	);
	assert.equal(field(dated("2026-13-01T10:00", "")), "availableFrom");
	assert.equal(
		field(dated("2026-12-01T10:00", ""), { ...context, timeZone: null }),
		"availableFrom",
	);
	const off = checkTicket(
		form({
			scheduled: false,
			availableFrom: "2026-12-01T10:00",
			hideUnavailable: true,
		}),
		context,
	);
	assert.ok(off.ok);
	assert.equal(off.values.availableFrom, null);
	assert.equal(off.values.hideUnavailable, false);
});

test("the waiting list: Waitlist on, and how long an offer holds", () => {
	const on = { waitlist: true };
	assert.equal(
		field(form({ ...on, waitlistAfterOn: true, waitlistAfter: "" })),
		"waitlistAfter",
	);
	assert.equal(
		field(form({ ...on, waitlistAfterOn: true, waitlistAfter: "0" })),
		"waitlistAfter",
	);
	assert.equal(
		field(
			form({
				...on,
				capped: true,
				capacity: "50",
				waitlistAfterOn: true,
				waitlistAfter: "50",
			}),
		),
		"waitlistAfter",
	);
	assert.equal(field(form({ ...on, offerHours: "0" })), "offerHours");
	assert.equal(field(form({ ...on, offerHours: "169" })), "offerHours");
	const r = checkTicket(
		form({
			...on,
			capped: true,
			capacity: "50",
			waitlistAfterOn: true,
			waitlistAfter: "40",
			offerHours: "48",
		}),
		context,
	);
	assert.ok(r.ok);
	assert.equal(r.values.waitlistAfter, 40);
	assert.equal(r.values.offerHours, 48);
	assert.equal(r.values.waitlistAuto, true);
	// Off: none of it kept.
	const off = checkTicket(
		form({ waitlistAfterOn: true, waitlistAfter: "x", offerHours: "x" }),
		context,
	);
	assert.ok(off.ok);
	assert.equal(off.values.waitlistAfter, null);
	assert.equal(off.values.waitlistAuto, false);
});

test("needs approval: one place a booking, no waiting list, hours to pay", () => {
	assert.equal(field(form({ needsApproval: true })), "ok");
	assert.equal(
		field(form({ needsApproval: true, booking: "group" })),
		"needsApproval",
	);
	assert.equal(
		field(form({ needsApproval: true, waitlist: true })),
		"needsApproval",
	);
	// Paid: the accepted guest's hours to pay are kept, and checked.
	const paid = checkTicket(
		form({ needsApproval: true, paid: true, price: "500", offerHours: "48" }),
		context,
	);
	assert.ok(paid.ok);
	assert.equal(paid.values.needsApproval, true);
	assert.equal(paid.values.offerHours, 48);
	assert.equal(
		field(
			form({ needsApproval: true, paid: true, price: "500", offerHours: "0" }),
		),
		"offerHours",
	);
	// Free: no hours to pay, so they aren't asked.
	assert.equal(field(form({ needsApproval: true, offerHours: "x" })), "ok");
});
