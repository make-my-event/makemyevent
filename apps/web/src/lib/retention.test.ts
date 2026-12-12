import assert from "node:assert/strict";
import { test } from "node:test";
import {
	accountStep,
	ERASE_AFTER_MS,
	WARN_BEFORE_MS,
} from "./retention-steps.ts";

test("an account is kept, warned a week ahead, then erased at three years", () => {
	assert.equal(accountStep(ERASE_AFTER_MS - WARN_BEFORE_MS - 1), "keep");
	assert.equal(accountStep(ERASE_AFTER_MS - WARN_BEFORE_MS), "warn");
	assert.equal(accountStep(ERASE_AFTER_MS - 1), "warn");
	assert.equal(accountStep(ERASE_AFTER_MS), "erase");
});

test("the warning comes at least 48 hours ahead", () => {
	assert.ok(WARN_BEFORE_MS >= 48 * 60 * 60 * 1000);
});
