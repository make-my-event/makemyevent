import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { eventId, readWebhook, verifySignature } from "./cashfree-webhook.ts";

const secret = "cfsk_ma_test_not_a_real_secret";
const sign = (body: string, ts: string, key = secret) =>
	createHmac("sha256", key)
		.update(ts + body)
		.digest("base64");

const body = JSON.stringify({
	type: "PAYMENT_SUCCESS_WEBHOOK",
	event_time: "2026-11-30T10:00:00+05:30",
	data: {
		order: {
			order_id: "0b5f8e2a-1c3d-4e5f-8a9b-0c1d2e3f4a5b",
			order_amount: 520.0,
			order_currency: "INR",
		},
		payment: {
			cf_payment_id: "1453995084705707520",
			payment_status: "SUCCESS",
		},
	},
});

test("a webhook Cashfree signed is accepted", () => {
	const ts = "1764500000000";
	assert.deepEqual(
		verifySignature({
			rawBody: body,
			signature: sign(body, ts),
			timestamp: ts,
			secret,
		}),
		{ ok: true },
	);
});

test("a retry keeps its original timestamp, and is still accepted", () => {
	// Cashfree's retries and resends carry the first delivery's timestamp
	// (seen in sandbox 45 minutes later); a freshness window refused them all.
	const old = "1700000000000";
	assert.equal(
		verifySignature({
			rawBody: body,
			signature: sign(body, old),
			timestamp: old,
			secret,
		}).ok,
		true,
	);
});

test("a changed body, another secret, or no signature is refused", () => {
	const ts = "1764500000000";
	const check = (
		rawBody: string,
		signature: string | null,
		timestamp: string | null,
	) => verifySignature({ rawBody, signature, timestamp, secret });
	assert.equal(check(`${body} `, sign(body, ts), ts).ok, false);
	assert.equal(check(body.replace("520", "1"), sign(body, ts), ts).ok, false);
	assert.equal(check(body, sign(body, ts, "another"), ts).ok, false);
	assert.equal(check(body, null, ts).ok, false);
	assert.equal(check(body, sign(body, ts), null).ok, false);
	assert.equal(check(body, "not base64 at all!!", ts).ok, false);
	assert.equal(check(body, sign(body, ts), "12ab").ok, false);
	// The timestamp is signed too: changing it breaks the signature.
	assert.equal(check(body, sign(body, ts), "1764500000001").ok, false);
});

test("reading: only the type and the order", () => {
	assert.deepEqual(readWebhook(body), {
		kind: "payment",
		type: "PAYMENT_SUCCESS_WEBHOOK",
		orderId: "0b5f8e2a-1c3d-4e5f-8a9b-0c1d2e3f4a5b",
	});
	// Another payload version, with fields this app never reads: still read.
	const v2023 = JSON.stringify({
		type: "PAYMENT_FAILED_WEBHOOK",
		data: { order: { order_id: "0b5f8e2a-1c3d-4e5f-8a9b-0c1d2e3f4a5b" } },
	});
	assert.equal(readWebhook(v2023).kind, "payment");
});

test("reading: other kinds are noted, nonsense is bad", () => {
	assert.equal(readWebhook('{"type":"REFUND_STATUS_WEBHOOK"}').kind, "other");
	assert.equal(readWebhook('{"type":"PAYMENT_CHARGES_WEBHOOK"}').kind, "other");
	assert.equal(readWebhook("not json").kind, "bad");
	assert.equal(
		readWebhook(body.replace("0b5f8e2a-", "x' OR 1=1;--")).kind,
		"bad",
	);
});

test("reading: a refund of ours says which attempt", () => {
	const refund = JSON.stringify({
		type: "REFUND_STATUS_WEBHOOK",
		data: {
			refund: {
				refund_id: "r0b5f8e2a1c3d4e5f8a9b0c1d2e3f4a5ba1",
				order_id: "104ea65a-e4fd-494b-887b-b4466319ddea",
				refund_status: "SUCCESS",
			},
		},
	});
	assert.deepEqual(readWebhook(refund), {
		kind: "refund",
		type: "REFUND_STATUS_WEBHOOK",
		orderId: "104ea65a-e4fd-494b-887b-b4466319ddea",
		refundId: "0b5f8e2a-1c3d-4e5f-8a9b-0c1d2e3f4a5b",
		attempt: 1,
	});
});

test("retries share an id", () => {
	assert.equal(eventId(body), eventId(body));
	assert.match(eventId(body), /^[0-9a-f]{64}$/);
});
