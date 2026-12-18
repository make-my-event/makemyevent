import assert from "node:assert/strict";
import { test } from "node:test";
import { readSettlement } from "./cashfree-settlement.ts";

const order = "104ea65a-e4fd-494b-887b-b4466319ddea";

// The shape sandbox answered on 2026-12-16 for a paid, unsettled order.
const answer = (settlement: Record<string, unknown>) => ({
	order_details: {
		order_amount: 520.0,
		order_currency: "INR",
		order_id: order,
		order_tags: null,
	},
	payment_details: {
		cf_payment_id: "1481186992108379648",
		payment_amount: 520.0,
		payment_currency: "INR",
		pg_service_charge: 9.88,
		pg_service_tax: 1.78,
		settlement_amount: 508.34,
	},
	settlement_details: {
		cf_settlement_id: null,
		settlement_currency: "INR",
		settlement_initiated_on: null,
		settlement_processed_on: null,
		settlement_type: "",
		settlement_utr: null,
		status: "",
		status_description: "",
		...settlement,
	},
});

test("an order Cashfree hasn't settled is waiting", () => {
	assert.deepEqual(readSettlement(answer({}), order), {
		state: "waiting",
		status: null,
	});
});

test("pending and failed settlements are waiting", () => {
	for (const status of [
		"PENDING",
		"PENDING_WITH_CASHFREE",
		"PENDING_WITH_BANK",
		"FAILED",
	])
		assert.deepEqual(
			readSettlement(answer({ status, cf_settlement_id: 77 }), order),
			{ state: "waiting", status },
		);
});

test("a successful settlement gives what reached the bank", () => {
	const got = readSettlement(
		answer({
			status: "SUCCESS",
			cf_settlement_id: 123456,
			settlement_utr: "CB0312048765",
			settlement_processed_on: "2026-12-03T09:15:22+05:30",
		}),
		order,
	);
	assert.deepEqual(got, {
		state: "settled",
		settlementId: "123456",
		utr: "CB0312048765",
		cfPaymentId: "1481186992108379648",
		paymentMinor: 52000n,
		settledMinor: 50834n,
		currency: "INR",
		at: new Date("2026-12-03T03:45:22Z"),
	});
});

test("success without a settlement id is still waiting", () => {
	assert.deepEqual(readSettlement(answer({ status: "SUCCESS" }), order), {
		state: "waiting",
		status: "SUCCESS",
	});
});

test("another order's answer, or nonsense, is refused", () => {
	assert.equal(
		readSettlement(answer({}), "00000000-0000-4000-8000-000000000000"),
		null,
	);
	assert.equal(readSettlement({ hello: "world" }, order), null);
	assert.equal(readSettlement(null, order), null);
});

test("a strange UTR is dropped, a strange settlement id refused", () => {
	const got = readSettlement(
		answer({
			status: "SUCCESS",
			cf_settlement_id: "77",
			settlement_utr: "UTR; DROP",
		}),
		order,
	);
	assert.equal(got?.state === "settled" ? got.utr : "x", null);
	assert.deepEqual(
		readSettlement(
			answer({ status: "SUCCESS", cf_settlement_id: "bad id!" }),
			order,
		),
		{ state: "waiting", status: "SUCCESS" },
	);
});
