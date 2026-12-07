import assert from "node:assert/strict";
import { test } from "node:test";
import { readBillingDetails, stateName } from "./billing.ts";

const kerala = {
	legalName: "  Kochi   Design Guild ",
	addressLine1: "12 MG Road",
	addressLine2: " ",
	city: "Kochi",
	stateCode: "32",
	postcode: "682 016",
	gstin: "32abcde1234f1z5",
	pan: "abcde1234f",
	billingEmail: " Accounts@Example.com ",
};

test("billing details, tidied", () => {
	assert.deepEqual(readBillingDetails(kerala), {
		ok: true,
		value: {
			legalName: "Kochi Design Guild",
			addressLine1: "12 MG Road",
			addressLine2: null,
			city: "Kochi",
			stateCode: "32",
			postcode: "682016",
			gstin: "32ABCDE1234F1Z5",
			pan: "ABCDE1234F",
			billingEmail: "accounts@example.com",
		},
	});
});

test("GSTIN is optional", () => {
	const result = readBillingDetails({ ...kerala, gstin: "" });
	assert.ok(result.ok);
	assert.equal(result.value.gstin, null);
});

test("each wrong field is named", () => {
	const field = (patch: Partial<typeof kerala>) => {
		const result = readBillingDetails({ ...kerala, ...patch });
		return result.ok ? null : result.field;
	};
	assert.equal(field({ legalName: " " }), "legalName");
	assert.equal(field({ addressLine1: "" }), "addressLine1");
	assert.equal(field({ city: "" }), "city");
	assert.equal(field({ stateCode: "28" }), "stateCode");
	assert.equal(field({ postcode: "012345" }), "postcode");
	assert.equal(field({ pan: "ABCD1234F" }), "pan");
	assert.equal(field({ gstin: "32ABCDE1234F1X5" }), "gstin");
	assert.equal(field({ billingEmail: "no-at-sign" }), "billingEmail");
});

test("a GSTIN must match its state and PAN", () => {
	const wrongState = readBillingDetails({ ...kerala, stateCode: "29" });
	assert.ok(!wrongState.ok);
	assert.equal(wrongState.field, "gstin");
	const wrongPan = readBillingDetails({ ...kerala, pan: "ZZZZZ9999Z" });
	assert.ok(!wrongPan.ok);
	assert.equal(wrongPan.field, "gstin");
});

test("states by code", () => {
	assert.equal(stateName("32"), "Kerala");
	assert.equal(stateName("37"), "Andhra Pradesh");
	assert.equal(stateName("28"), null);
});
