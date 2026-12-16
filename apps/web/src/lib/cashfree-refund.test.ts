import assert from "node:assert/strict";
import { test } from "node:test";
import {
	cashfreeRefundId,
	readRefund,
	readRefundId,
	readRefundWebhook,
	refundIdempotencyKey,
} from "./cashfree-refund.ts";

const refund = "0b5f8e2a-1c3d-4e5f-8a9b-0c1d2e3f4a5b";
const order = "104ea65a-e4fd-494b-887b-b4466319ddea";
const id = cashfreeRefundId(refund, 2);

test("a refund attempt's Cashfree id: letters and digits, back again", () => {
	assert.equal(id, "r0b5f8e2a1c3d4e5f8a9b0c1d2e3f4a5ba2");
	assert.match(id, /^[0-9A-Za-z]{3,40}$/);
	assert.deepEqual(readRefundId(id), { refundId: refund, attempt: 2 });
	assert.equal(cashfreeRefundId(refund, 99).length, 36);
	assert.equal(readRefundId("refund_123"), null);
	assert.equal(readRefundId(`${id}0`.replace("a2", "a0")), null);
	assert.throws(() => cashfreeRefundId("nope", 1));
	assert.throws(() => cashfreeRefundId(refund, 0));
});

test("the idempotency key is a UUID, one per attempt", () => {
	const key = refundIdempotencyKey(id);
	assert.match(
		key,
		/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/,
	);
	assert.equal(refundIdempotencyKey(id), key);
	assert.notEqual(refundIdempotencyKey(cashfreeRefundId(refund, 3)), key);
});

const entity = (over: Record<string, unknown> = {}) => ({
	cf_payment_id: "1481186992108379648",
	cf_refund_id: 7751234,
	refund_id: id,
	order_id: order,
	entity: "refund",
	refund_amount: 520.0,
	refund_currency: "INR",
	refund_status: "PENDING",
	status_description: "In Progress",
	refund_type: "MERCHANT_INITIATED",
	...over,
});

test("Cashfree's refund record, read", () => {
	assert.deepEqual(readRefund(entity(), order, id), {
		status: "PENDING",
		cfRefundId: "7751234",
		amountMinor: 52000n,
		currency: "INR",
		note: "In Progress",
	});
	assert.equal(
		readRefund(
			entity({ refund_status: "SUCCESS", refund_amount: "520.05" }),
			order,
			id,
		)?.amountMinor,
		52005n,
	);
});

test("another order's or attempt's refund, or nonsense, is refused", () => {
	assert.equal(
		readRefund(entity(), "00000000-0000-4000-8000-000000000000", id),
		null,
	);
	assert.equal(readRefund(entity(), order, cashfreeRefundId(refund, 1)), null);
	assert.equal(
		readRefund(entity({ refund_status: "ok; drop" }), order, id),
		null,
	);
	assert.equal(readRefund(null, order, id), null);
});

test("a refund webhook gives its order and attempt", () => {
	const body = {
		type: "REFUND_STATUS_WEBHOOK",
		event_time: "2026-12-16T10:00:00+05:30",
		data: {
			refund: {
				cf_refund_id: 7751234,
				refund_id: id,
				order_id: order,
				refund_status: "SUCCESS",
			},
		},
	};
	assert.deepEqual(readRefundWebhook(body), {
		orderId: order,
		refundId: refund,
		attempt: 2,
	});
	assert.equal(
		readRefundWebhook({
			...body,
			data: { refund: { ...body.data.refund, refund_id: "someone-elses" } },
		}),
		null,
	);
	assert.equal(
		readRefundWebhook({ ...body, type: "AUTO_REFUND_STATUS_WEBHOOK" }),
		null,
	);
});
