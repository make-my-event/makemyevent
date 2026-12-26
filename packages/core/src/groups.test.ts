import assert from "node:assert/strict";
import { test } from "node:test";
import {
	defaultGroupName,
	groupModeOf,
	groupName,
	groupNameProblems,
	groupSetup,
	resizeGroupNames,
} from "./groups.ts";

test("default names count from one", () => {
	assert.equal(defaultGroupName(0), "Group 1");
	assert.equal(groupName({ position: 2, name: null }), "Group 3");
	assert.equal(groupName({ position: 2, name: "Table C" }), "Table C");
});

test("mode falls back to check-in", () => {
	assert.equal(groupModeOf("register"), "register");
	assert.equal(groupModeOf("anything"), "check_in");
});

test("name problems: empty is fine, duplicates and long names are not", () => {
	assert.deepEqual(groupNameProblems(["", "Red", " red ", "x".repeat(41)]), [
		null,
		null,
		"Same as group 2. Give each group its own name.",
		"Up to 40 characters.",
	]);
});

test("resizing keeps typed names and clamps to 2–50", () => {
	assert.deepEqual(resizeGroupNames(["A", "B", "C"], 2), ["A", "B"]);
	assert.deepEqual(resizeGroupNames(["A"], 3), ["A", "", ""]);
	assert.equal(resizeGroupNames([], 1).length, 2);
	assert.equal(resizeGroupNames([], 99).length, 50);
});

test("setup needs two to fifty groups", () => {
	assert.equal(
		groupSetup.safeParse({ enabled: true, mode: "check_in", names: ["a"] })
			.success,
		false,
	);
	assert.equal(
		groupSetup.safeParse({ enabled: true, mode: "register", names: ["", ""] })
			.success,
		true,
	);
	assert.equal(
		groupSetup.safeParse({ enabled: true, mode: "door", names: ["", ""] })
			.success,
		false,
	);
});
