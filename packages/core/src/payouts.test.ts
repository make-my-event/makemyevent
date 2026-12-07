import assert from "node:assert/strict";
import { test } from "node:test";
import {
	destinationHint,
	destinationKey,
	panHint,
	readDestination,
	readUtr,
} from "./payouts.ts";

const bank = {
	method: "bank",
	holderName: "  Asha   Rao ",
	accountNumber: "1234 5678 9012",
	confirmAccountNumber: "123456789012",
	ifsc: "hdfc0001234",
	upiId: "",
};

test("a bank account, tidied", () => {
	assert.deepEqual(readDestination(bank), {
		ok: true,
		value: {
			method: "bank",
			holderName: "Asha Rao",
			accountNumber: "123456789012",
			ifsc: "HDFC0001234",
		},
	});
});

test("each wrong field is named", () => {
	const field = (patch: Partial<typeof bank>) => {
		const result = readDestination({ ...bank, ...patch });
		return result.ok ? null : result.field;
	};
	assert.equal(field({ holderName: " " }), "holderName");
	assert.equal(
		field({ accountNumber: "12345", confirmAccountNumber: "12345" }),
		"accountNumber",
	);
	assert.equal(
		field({ confirmAccountNumber: "123456789013" }),
		"confirmAccountNumber",
	);
	assert.equal(field({ ifsc: "HDFC1001234" }), "ifsc");
	assert.equal(field({ method: "cash" }), "method");
	assert.equal(field({ method: "upi", upiId: "no-handle" }), "upiId");
});

test("a UPI ID, lowercased", () => {
	const result = readDestination({
		...bank,
		method: "upi",
		upiId: " Asha.Rao@OKHDFCBANK ",
	});
	assert.ok(result.ok);
	assert.deepEqual(result.value, {
		method: "upi",
		holderName: "Asha Rao",
		upiId: "asha.rao@okhdfcbank",
	});
});

test("hints show only the end", () => {
	assert.equal(
		destinationHint({
			method: "bank",
			holderName: "A",
			accountNumber: "123456789012",
			ifsc: "HDFC0001234",
		}),
		"••••9012",
	);
	assert.equal(
		destinationHint({
			method: "upi",
			holderName: "A",
			upiId: "asha.rao@okhdfcbank",
		}),
		"as••••@okhdfcbank",
	);
	assert.equal(panHint("ABCDE1234F"), "••••234F");
});

test("the same account typed two ways has one key", () => {
	const a = readDestination(bank);
	const b = readDestination({
		...bank,
		accountNumber: "123456789012",
		ifsc: "HDFC0001234",
	});
	assert.ok(a.ok && b.ok);
	assert.equal(destinationKey(a.value), destinationKey(b.value));
});

test("a UTR", () => {
	assert.equal(readUtr(" hdfc r5 2026120712345 "), "HDFCR52026120712345");
	assert.equal(readUtr("12345"), null);
	assert.equal(readUtr("UTR#1234567"), null);
});
