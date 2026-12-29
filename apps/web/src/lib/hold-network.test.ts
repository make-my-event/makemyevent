import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { holdNetwork } from "./hold-network.ts";

test("a network's hold key is a fixed, keyed hash, never the address", () => {
	const master = randomBytes(32);
	const one = holdNetwork(master, "203.0.113.7");
	assert.match(one ?? "", /^[0-9a-f]{32}$/);
	assert.equal(holdNetwork(master, "203.0.113.7"), one);
	assert.notEqual(holdNetwork(master, "203.0.113.8"), one);
	assert.notEqual(holdNetwork(randomBytes(32), "203.0.113.7"), one);
	assert.ok(!one?.includes("203"));
});

test("an unknown network is not capped", () => {
	assert.equal(holdNetwork(randomBytes(32), "unknown"), null);
	assert.equal(holdNetwork(randomBytes(32), ""), null);
});
