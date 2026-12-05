import assert from "node:assert/strict";
import { test } from "node:test";
import {
	guestPaymentText,
	offlinePaymentText,
	readOfflinePayment,
} from "./offline-payment.ts";

test("complimentary has no amount, whatever was typed", () => {
	assert.deepEqual(
		readOfflinePayment({ how: "complimentary", amount: "500" }),
		{
			ok: true,
			value: { how: "complimentary", amountMinor: null },
		},
	);
});

test("paid needs an amount from ₹1 to ₹10,00,000", () => {
	assert.deepEqual(readOfflinePayment({ how: "cash", amount: "₹1,200.50" }), {
		ok: true,
		value: { how: "cash", amountMinor: 120050n },
	});
	for (const amount of ["", "0", "0.00", "abc", "10000001"])
		assert.equal(readOfflinePayment({ how: "upi", amount }).ok, false, amount);
	assert.equal(readOfflinePayment({ how: "card", amount: "500" }).ok, false);
});

test("said in words for the guest list", () => {
	assert.equal(offlinePaymentText("cash", 50000n), "Paid ₹500 · Cash");
	assert.equal(offlinePaymentText("complimentary", null), "Complimentary");
	assert.equal(offlinePaymentText(null, null), "Payment not recorded");
});

test("shown only for guests the team added on a paid ticket", () => {
	const guest = {
		source: "invite",
		priceMinor: 50000n,
		paidHow: null,
		paidAmountMinor: null,
	};
	assert.equal(guestPaymentText(guest), "Payment not recorded");
	assert.equal(guestPaymentText({ ...guest, source: "self" }), null);
	assert.equal(guestPaymentText({ ...guest, source: "paid" }), null);
	assert.equal(guestPaymentText({ ...guest, priceMinor: 0n }), null);
	assert.equal(
		guestPaymentText({ ...guest, source: "bulk", paidHow: "complimentary" }),
		"Complimentary",
	);
});
