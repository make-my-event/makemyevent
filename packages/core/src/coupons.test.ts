import assert from "node:assert/strict";
import { test } from "node:test";
import {
	cleanCouponCode,
	couponPrice,
	couponTicketProblem,
	couponValueText,
	readCoupon,
} from "./coupons.ts";

const base = {
	code: "early20",
	kind: "percent",
	value: "20",
	allTickets: true,
	ticketIds: [],
	maxUses: "",
	startsAt: null,
	endsAt: null,
	active: true,
};

test("a percentage is rounded down to the paisa", () => {
	assert.equal(couponPrice(33_333n, "percent", 10n), 30_000n);
	assert.equal(couponPrice(50_000n, "percent", 20n), 40_000n);
	assert.equal(couponPrice(50_000n, "percent", 100n), 0n);
});

test("an amount never takes a price below zero", () => {
	assert.equal(couponPrice(50_000n, "amount", 10_000n), 40_000n);
	assert.equal(couponPrice(50_000n, "amount", 90_000n), 0n);
});

test("a price left under ₹10 is charged ₹10", () => {
	assert.equal(couponPrice(1_500n, "amount", 1_000n), 1_000n);
	assert.equal(couponPrice(2_000n, "percent", 99n), 1_000n);
	assert.equal(couponPrice(1_000n, "amount", 1_000n), 0n);
});

test("codes are matched upper-case", () => {
	assert.equal(cleanCouponCode("  early20 "), "EARLY20");
});

test("a good code reads", () => {
	const r = readCoupon(base);
	assert.ok(r.ok);
	assert.equal(r.value.code, "EARLY20");
	assert.equal(r.value.value, 20n);
	assert.equal(r.value.maxUses, null);
});

test("an amount is read in rupees", () => {
	const r = readCoupon({ ...base, kind: "amount", value: "99.50" });
	assert.ok(r.ok);
	assert.equal(r.value.value, 9_950n);
});

test("bad input names its field", () => {
	const cases: [Partial<typeof base>, string][] = [
		[{ code: "ab" }, "code"],
		[{ code: "EARLY 20" }, "code"],
		[{ value: "0" }, "value"],
		[{ value: "101" }, "value"],
		[{ value: "12.5" }, "value"],
		[{ allTickets: false }, "tickets"],
		[{ maxUses: "0" }, "maxUses"],
	];
	for (const [change, field] of cases) {
		const r = readCoupon({ ...base, ...change });
		assert.ok(!r.ok, JSON.stringify(change));
		assert.equal(r.field, field);
	}
	const dates = readCoupon({
		...base,
		startsAt: new Date("2027-01-02"),
		endsAt: new Date("2027-01-01"),
	});
	assert.ok(!dates.ok);
	assert.equal(dates.field, "endsAt");
});

test("a code that leaves a ticket under ₹10 is named", () => {
	const tickets = [
		{ name: "General", priceMinor: 50_000n },
		{ name: "Student", priceMinor: 1_500n },
	];
	assert.match(
		couponTicketProblem("amount", 1_000n, tickets) ?? "",
		/Student \(₹15\) to ₹5/,
	);
	assert.equal(couponTicketProblem("amount", 1_500n, tickets.slice(1)), null);
	assert.equal(couponTicketProblem("percent", 100n, tickets), null);
	assert.equal(couponTicketProblem("percent", 20n, tickets), null);
});

test("value in words", () => {
	assert.equal(couponValueText("percent", 20n), "20% off");
	assert.equal(couponValueText("amount", 10_000n), "₹100 off");
});
