import assert from "node:assert/strict";
import { test } from "node:test";
import { financeTotals, withdrawalOpensAt } from "./finance.ts";

test("earnings are paid orders only; paid with no place goes back to guests", () => {
	const totals = financeTotals(
		[
			// ₹500 × 2, the guest paying the fee on top.
			{
				status: "paid",
				places: 2,
				sales: 100000n,
				guestPaid: 104000n,
				fees: 4000n,
				share: 100000n,
			},
			// ₹1000, the organizer absorbing ₹35.
			{
				status: "paid",
				places: 1,
				sales: 100000n,
				guestPaid: 100000n,
				fees: 3500n,
				share: 96500n,
			},
			{
				status: "paid_no_place",
				places: 1,
				sales: 50000n,
				guestPaid: 52000n,
				fees: 2000n,
				share: 50000n,
			},
		],
		0n,
		1,
	);
	assert.deepEqual(totals, {
		places: 3,
		sales: 200000n,
		absorbedFees: 3500n,
		earnings: 196500n,
		paidOut: 0n,
		balance: 196500n,
		toRefund: { orders: 1, amount: 52000n },
	});
});

test("balance is earnings less what was paid out", () => {
	const totals = financeTotals(
		[
			{
				status: "paid",
				places: 1,
				sales: 50000n,
				guestPaid: 52000n,
				fees: 2000n,
				share: 50000n,
			},
		],
		50000n,
	);
	assert.equal(totals.balance, 0n);
});

test("nothing sold is all zero", () => {
	const totals = financeTotals([]);
	assert.equal(totals.sales, 0n);
	assert.equal(totals.balance, 0n);
	assert.equal(totals.toRefund.orders, 0);
});

test("withdrawal opens 3 days after the end the first time, then 1 day", () => {
	const endsAt = new Date("2026-12-10T12:00:00Z");
	assert.equal(
		withdrawalOpensAt({ startsAt: null, endsAt }, false)?.toISOString(),
		"2026-12-13T12:00:00.000Z",
	);
	assert.equal(
		withdrawalOpensAt({ startsAt: null, endsAt }, true)?.toISOString(),
		"2026-12-11T12:00:00.000Z",
	);
});

test("an event with no end counts from its start; none at all has no date", () => {
	const startsAt = new Date("2026-12-10T12:00:00Z");
	assert.equal(
		withdrawalOpensAt({ startsAt, endsAt: null }, true)?.toISOString(),
		"2026-12-11T12:00:00.000Z",
	);
	assert.equal(withdrawalOpensAt({ startsAt: null, endsAt: null }, true), null);
});
