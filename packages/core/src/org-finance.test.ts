import assert from "node:assert/strict";
import { test } from "node:test";
import {
	type OrgEventMoney,
	orgEventState,
	orgFinanceTotals,
	sortOrgEvents,
} from "./finance.ts";

const now = new Date("2026-12-08T10:00:00Z");
const day = 86_400_000;

function row(over: Partial<OrgEventMoney> & { name?: string }) {
	return {
		name: "",
		status: "completed",
		sales: 100_000n,
		share: 96_500n,
		settled: 96_500n,
		paidOut: 0n,
		requested: 0n,
		opensAt: new Date(now.getTime() - day),
		...over,
	};
}

test("a row's state: requested, paid, held, waiting, ready", () => {
	assert.equal(orgEventState(row({}), now), "ready");
	assert.equal(orgEventState(row({ requested: 96_500n }), now), "requested");
	assert.equal(orgEventState(row({ paidOut: 96_500n }), now), "paid");
	assert.equal(orgEventState(row({ status: "cancelled" }), now), "held");
	assert.equal(
		orgEventState(row({ opensAt: new Date(now.getTime() + day) }), now),
		"waiting",
	);
	assert.equal(orgEventState(row({ opensAt: null }), now), "waiting");
	// Opens exactly now: open.
	assert.equal(orgEventState(row({ opensAt: now }), now), "ready");
	// Open, but Cashfree hasn't settled any of it yet.
	assert.equal(orgEventState(row({ settled: 0n }), now), "processing");
	// Partly settled: what has settled is ready.
	assert.equal(orgEventState(row({ settled: 50_000n }), now), "ready");
	// A refund that took more than was left: nothing to withdraw.
	assert.equal(orgEventState(row({ paidOut: 100_000n }), now), "paid");
});

test("ready first, then requested, waiting soonest first, held, paid latest first", () => {
	const sorted = sortOrgEvents(
		[
			row({
				name: "paid old",
				paidOut: 96_500n,
				opensAt: new Date(now.getTime() - 9 * day),
			}),
			row({
				name: "waiting later",
				opensAt: new Date(now.getTime() + 5 * day),
			}),
			row({ name: "held", status: "cancelled" }),
			row({ name: "ready" }),
			row({
				name: "paid new",
				paidOut: 96_500n,
				opensAt: new Date(now.getTime() - 2 * day),
			}),
			row({ name: "waiting soon", opensAt: new Date(now.getTime() + day) }),
			row({ name: "requested", requested: 96_500n }),
		],
		now,
	);
	assert.deepEqual(
		sorted.map((r) => r.name),
		[
			"ready",
			"requested",
			"waiting soon",
			"waiting later",
			"held",
			"paid new",
			"paid old",
		],
	);
});

test("totals: what one press withdraws, what is waiting and when it opens", () => {
	const totals = orgFinanceTotals(
		[
			row({}),
			row({
				share: 50_000n,
				settled: 50_000n,
				sales: 52_000n,
				paidOut: 10_000n,
			}),
			row({ settled: 0n }),
			row({ requested: 96_500n }),
			row({ opensAt: new Date(now.getTime() + 3 * day) }),
			row({ opensAt: new Date(now.getTime() + day) }),
			row({ status: "cancelled" }),
			row({ paidOut: 96_500n }),
		],
		now,
	);
	assert.deepEqual(totals.ready, { amount: 96_500n + 40_000n, events: 2 });
	assert.equal(totals.processing, 96_500n);
	assert.equal(totals.requested, 96_500n);
	assert.deepEqual(totals.waiting, {
		amount: 2n * 96_500n,
		next: new Date(now.getTime() + day),
	});
	assert.equal(totals.held, 96_500n);
	assert.equal(totals.paidOut, 106_500n);
	assert.equal(totals.sales, 7n * 100_000n + 52_000n);
	assert.equal(totals.fees, 7n * 3_500n + 2_000n);
});
