import assert from "node:assert/strict";
import { test } from "node:test";
import { posterShape, shapeOfSize } from "./poster-shape.ts";

test("the shape is read from the stored name", () => {
	assert.equal(posterShape("events/abc/poster-sq-123"), "square");
	assert.equal(
		posterShape(
			"https://x.supabase.co/storage/v1/object/public/event-media/events/abc/poster-sq-123-540.webp",
		),
		"square",
	);
	assert.equal(posterShape("events/abc/poster-123"), "portrait");
	// Only the file's own name counts, not a folder that happens to match.
	assert.equal(posterShape("events/poster-sq-x/poster-123"), "portrait");
});

test("square and wider stay square; taller becomes 4:5", () => {
	assert.equal(shapeOfSize(1080, 1080), "square");
	assert.equal(shapeOfSize(1920, 1080), "square");
	assert.equal(shapeOfSize(1000, 1100), "square");
	assert.equal(shapeOfSize(1080, 1350), "portrait");
	assert.equal(shapeOfSize(1080, 1920), "portrait");
	assert.equal(shapeOfSize(10, 0), "portrait");
});
