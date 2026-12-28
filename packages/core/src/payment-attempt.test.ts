import assert from "node:assert/strict";
import test from "node:test";
import { type AttemptOrder, attemptState } from "./payment-attempt.ts";

const now = new Date("2026-12-28T10:00:00Z");
const later = new Date("2026-12-28T10:20:00Z");
const earlier = new Date("2026-12-28T09:00:00Z");
const base: AttemptOrder = {
	status: "pending",
	lastAttempt: null,
	expiresAt: later,
	totalMinor: 52000n,
	quantity: 1,
	refundedPlaces: 0,
};

test("paid ones", () => {
	assert.deepEqual(attemptState({ ...base, status: "paid" }, now), {
		kind: "paid",
		label: "Paid",
	});
	assert.equal(
		attemptState({ ...base, status: "paid", totalMinor: 0n }, now).label,
		"Free with code",
	);
	assert.equal(
		attemptState({ ...base, status: "paid", refundedPlaces: 1 }, now).label,
		"Paid, refunded",
	);
	assert.equal(
		attemptState({ ...base, status: "paid_no_place" }, now).label,
		"Paid, no place left",
	);
});

test("still open", () => {
	assert.equal(attemptState(base, now).label, "Paying now");
	assert.deepEqual(attemptState({ ...base, lastAttempt: "FAILED" }, now), {
		kind: "failed",
		label: "Failed, can retry",
	});
	assert.equal(
		attemptState({ ...base, lastAttempt: "USER_DROPPED" }, now).label,
		"Left payment, can retry",
	);
});

test("ended, by expiry or past its time", () => {
	assert.deepEqual(attemptState({ ...base, status: "expired" }, now), {
		kind: "ended",
		label: "Not completed",
	});
	assert.equal(
		attemptState({ ...base, expiresAt: earlier }, now).label,
		"Not completed",
	);
	assert.equal(
		attemptState({ ...base, status: "expired", lastAttempt: "FAILED" }, now)
			.label,
		"Failed",
	);
	assert.equal(
		attemptState(
			{ ...base, status: "expired", lastAttempt: "USER_DROPPED" },
			now,
		).label,
		"Left payment",
	);
});
