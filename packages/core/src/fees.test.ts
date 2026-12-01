import assert from "node:assert/strict";
import { test } from "node:test";
import {
	decimalToMinor,
	feeFor,
	formatRupees,
	minorToDecimal,
	rupeesToMinor,
} from "./fees.ts";

test("₹500 with the guest paying: ₹11.80 gateway, ₹8.20 platform", () => {
	const f = feeFor(50_000n, "guest");
	assert.equal(f.gateway, 1_180n);
	assert.equal(f.platform, 820n);
	assert.equal(f.fee, 2_000n);
	assert.equal(f.total, 52_000n);
	assert.equal(f.organizerShare, 50_000n);
});

test("the organizer absorbing it: the guest pays the price only", () => {
	const f = feeFor(50_000n, "organizer");
	assert.equal(f.total, 50_000n);
	assert.equal(f.organizerShare, 48_000n);
});

test("the lowest price, ₹10, still leaves the organizer something", () => {
	const f = feeFor(1_000n, "organizer");
	assert.equal(f.fee, 24n + 7n + 500n);
	assert.ok(f.organizerShare > 0n);
});

test("parts round up to the paisa, never under 3% + ₹5", () => {
	for (let p = 1_000n; p < 20_000n; p += 37n) {
		const f = feeFor(p, "guest");
		const floor = (p * 300n) / 10_000n + 500n;
		assert.ok(f.fee >= floor, `fee on ${p}`);
		assert.ok(f.fee <= floor + 2n, `fee on ${p}`);
		assert.equal(f.total, p + f.fee);
	}
});

test("free is free", () => {
	assert.deepEqual(feeFor(0n, "guest").total, 0n);
	assert.throws(() => feeFor(-1n, "guest"));
});

test("typed rupees to paise", () => {
	assert.equal(rupeesToMinor("500"), 50_000n);
	assert.equal(rupeesToMinor(" ₹1,200.5 "), 120_050n);
	assert.equal(rupeesToMinor("0.99"), 99n);
	for (const bad of ["", "abc", "1.234", "-5", "1e3", "5..0", "Infinity"])
		assert.equal(rupeesToMinor(bad), null, bad);
});

test("Cashfree's decimals both ways", () => {
	assert.equal(minorToDecimal(52_000n), "520.00");
	assert.equal(minorToDecimal(5n), "0.05");
	assert.equal(decimalToMinor(520), 52_000n);
	assert.equal(decimalToMinor(511.8), 51_180n);
	assert.equal(decimalToMinor("511.80"), 51_180n);
	assert.equal(decimalToMinor("x"), null);
});

test("formatting for people", () => {
	assert.equal(formatRupees(50_000n), "₹500");
	assert.equal(formatRupees(51_180n), "₹511.80");
	assert.equal(formatRupees(12_000_000n), "₹1,20,000");
});
