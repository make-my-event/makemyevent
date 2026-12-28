import assert from "node:assert/strict";
import test from "node:test";
import { paymentMethodLabel, paymentMethodOf } from "./payment-method.ts";

test("Cashfree's groups become ours", () => {
	assert.equal(paymentMethodOf("upi"), "upi");
	assert.equal(paymentMethodOf("upi_credit_card"), "upi");
	assert.equal(paymentMethodOf("credit_card"), "card");
	assert.equal(paymentMethodOf("debit_card"), "card");
	assert.equal(paymentMethodOf("prepaid_card"), "card");
	assert.equal(paymentMethodOf("credit_card_emi"), "emi");
	assert.equal(paymentMethodOf("cardless_emi"), "emi");
	assert.equal(paymentMethodOf("net_banking"), "net_banking");
	assert.equal(paymentMethodOf("wallet"), "wallet");
	assert.equal(paymentMethodOf("pay_later"), "pay_later");
	assert.equal(paymentMethodOf("Something_New"), "other");
});

test("none given is none", () => {
	assert.equal(paymentMethodOf(null), null);
	assert.equal(paymentMethodOf(undefined), null);
	assert.equal(paymentMethodOf("  "), null);
});

test("labels", () => {
	assert.equal(paymentMethodLabel("net_banking"), "Netbanking");
	assert.equal(paymentMethodLabel(null), null);
	assert.equal(paymentMethodLabel("unheard"), "Other");
});
