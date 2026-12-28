import assert from "node:assert/strict";
import { test } from "node:test";
import {
	financeTotals,
	salesSplit,
	percentOf,
	withdrawalOpensAt,
} from "./finance.ts";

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
				settledShare: 100000n,
			},
			// ₹1000, the organizer absorbing ₹35.
			{
				status: "paid",
				places: 1,
				sales: 100000n,
				guestPaid: 100000n,
				fees: 3500n,
				share: 96500n,
				settledShare: 0n,
			},
			{
				status: "paid_no_place",
				places: 1,
				sales: 50000n,
				guestPaid: 52000n,
				fees: 2000n,
				share: 50000n,
				settledShare: 50000n,
			},
		],
		0n,
		1,
	);
	assert.deepEqual(totals, {
		places: 3,
		sales: 200000n,
		absorbedFees: 3500n,
		refunds: { amount: 0n, cost: 0n },
		earnings: 196500n,
		paidOut: 0n,
		balance: 196500n,
		processing: 96500n,
		available: 100000n,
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
				settledShare: 50000n,
			},
		],
		50000n,
	);
	assert.equal(totals.balance, 0n);
	assert.equal(totals.available, 0n);
});

test("only settled earnings are available; the rest is processing", () => {
	const totals = financeTotals(
		[
			{
				status: "paid",
				places: 3,
				sales: 150000n,
				guestPaid: 156000n,
				fees: 6000n,
				share: 150000n,
				settledShare: 100000n,
			},
		],
		30000n,
	);
	assert.equal(totals.balance, 120000n);
	assert.equal(totals.processing, 50000n);
	assert.equal(totals.available, 70000n);
});

test("paid out before it settled: nothing shows as processing", () => {
	const totals = financeTotals(
		[
			{
				status: "paid",
				places: 5,
				sales: 250000n,
				guestPaid: 260000n,
				fees: 10000n,
				share: 250000n,
				settledShare: 100000n,
			},
		],
		250000n,
	);
	assert.equal(totals.balance, 0n);
	assert.equal(totals.processing, 0n);
	assert.equal(totals.available, 0n);
});

test("refunds come off earnings; no-place refunds off what's owed back", () => {
	const totals = financeTotals(
		[
			{
				status: "paid",
				places: 3,
				sales: 150000n,
				guestPaid: 156000n,
				fees: 6000n,
				share: 150000n,
				settledShare: 0n,
				refunded: 52000n,
				refundCost: 51180n,
			},
			{
				status: "paid_no_place",
				places: 1,
				sales: 50000n,
				guestPaid: 52000n,
				fees: 2000n,
				share: 50000n,
				settledShare: 0n,
				refunded: 52000n,
				refundCost: 50000n,
			},
		],
		0n,
		0,
	);
	assert.equal(totals.absorbedFees, 0n);
	assert.deepEqual(totals.refunds, { amount: 52000n, cost: 51180n });
	assert.equal(totals.earnings, 98820n);
	assert.equal(totals.processing, 98820n);
	assert.deepEqual(totals.toRefund, { orders: 0, amount: 0n });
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

test("the sales split adds up to the sales", () => {
	const t = financeTotals(
		[
			{
				status: "paid",
				places: 5,
				sales: 250000n,
				guestPaid: 260000n,
				fees: 10000n,
				share: 245000n,
				settledShare: 150000n,
				refunded: 52000n,
				refundCost: 50000n,
			},
		],
		100000n,
	);
	const parts = salesSplit(t);
	assert.ok(parts);
	assert.equal(
		parts.reduce((all, p) => all + p.amount, 0n),
		250000n,
	);
	assert.deepEqual(
		parts.map((p) => p.key),
		["paid_out", "available", "processing", "refunded", "fees"],
	);
	assert.equal(parts[0]?.amount, 100000n);
	assert.equal(parts[3]?.amount, 50000n);
	assert.equal(parts[4]?.amount, 5000n);
});

test("no split when nothing sold, or more paid out than earned", () => {
	assert.equal(salesSplit(financeTotals([])), null);
	const over = financeTotals(
		[
			{
				status: "paid",
				places: 1,
				sales: 50000n,
				guestPaid: 52000n,
				fees: 2000n,
				share: 50000n,
				settledShare: 0n,
			},
		],
		60000n,
	);
	assert.equal(salesSplit(over), null);
});

test("shares", () => {
	assert.equal(percentOf(1250n, 5000n), 25);
	assert.equal(percentOf(1n, 3n), 33.3);
	assert.equal(percentOf(5n, 0n), 0);
});
