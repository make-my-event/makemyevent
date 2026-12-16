import assert from "node:assert/strict";
import { test } from "node:test";
import { refundKinds, refundSums, shareOf } from "./refunds.ts";

// The orders of packages/db/checks/refunds.sql: the database's sums.
const group = {
	feePaidBy: "guest" as const,
	quantity: 3,
	refundedPlaces: 0,
	totalMinor: 156002n,
	gatewayFeeMinor: 3541n,
	platformFeeMinor: 2461n,
	organizerShareMinor: 150000n,
};
const team = {
	feePaidBy: "organizer" as const,
	quantity: 2,
	refundedPlaces: 0,
	totalMinor: 100000n,
	gatewayFeeMinor: 2361n,
	platformFeeMinor: 1641n,
	organizerShareMinor: 95998n,
};

test("each place's part of a fee adds up to the fee", () => {
	assert.equal(
		shareOf(3541n, 0, 1, 3) + shareOf(3541n, 1, 1, 3) + shareOf(3541n, 2, 1, 3),
		3541n,
	);
	assert.throws(() => shareOf(1n, 2, 2, 3));
});

test("price only: the price, all the organizer's", () => {
	assert.deepEqual(refundSums(group, 1, "price"), {
		amount: 50000n,
		organizer: 50000n,
	});
});

test("in full: price and fees back; the platform fee is ours to return", () => {
	assert.deepEqual(refundSums({ ...group, refundedPlaces: 1 }, 1, "full"), {
		amount: 52000n,
		organizer: 51180n,
	});
	assert.deepEqual(refundSums({ ...group, refundedPlaces: 2 }, 1, "full"), {
		amount: 52002n,
		organizer: 51181n,
	});
	// Every place in full is the whole order.
	assert.equal(refundSums(group, 3, "full").amount, group.totalMinor);
});

test("where the organizer absorbed the fees: what the guest paid", () => {
	assert.deepEqual(refundSums(team, 2, "full"), {
		amount: 100000n,
		organizer: 98359n,
	});
	assert.deepEqual(refundKinds(team), ["full"]);
	assert.deepEqual(refundKinds(group), ["full", "price"]);
});
