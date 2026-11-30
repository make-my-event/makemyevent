import assert from "node:assert/strict";
import { test } from "node:test";
import { type PublishFacts, publishNeeds } from "./publish-check.ts";

const ready: PublishFacts = {
	startsAt: new Date("2026-12-12T10:30:00Z"),
	endsAt: new Date("2026-12-12T14:00:00Z"),
	timeZone: "Asia/Kolkata",
	format: "offline",
	venueName: "White Room",
	onlineUrl: null,
	fileQuestions: 0,
};

const keys = (facts: PublishFacts) => publishNeeds(facts).map((n) => n.key);

test("a complete in-person event needs nothing", () => {
	assert.deepEqual(keys(ready), []);
});

test("each missing part is named once", () => {
	assert.deepEqual(keys({ ...ready, endsAt: null }), ["dates"]);
	assert.deepEqual(keys({ ...ready, timeZone: null }), ["zone"]);
	assert.deepEqual(keys({ ...ready, venueName: "  " }), ["venue"]);
	assert.deepEqual(keys({ ...ready, fileQuestions: 2 }), ["file"]);
});

test("online events need a link, hybrid ones a venue and a link", () => {
	assert.deepEqual(keys({ ...ready, format: "online", venueName: null }), [
		"link",
	]);
	assert.deepEqual(keys({ ...ready, format: "hybrid", venueName: null }), [
		"venue",
		"link",
	]);
	assert.deepEqual(
		keys({ ...ready, format: "hybrid", onlineUrl: "https://meet.example" }),
		[],
	);
});

test("file questions point to the form builder", () => {
	const [need] = publishNeeds({ ...ready, fileQuestions: 1 });
	assert.equal(need?.section, "form-builder");
});
