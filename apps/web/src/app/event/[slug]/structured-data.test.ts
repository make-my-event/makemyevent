import assert from "node:assert/strict";
import { test } from "node:test";
import { type EventFacts, eventJsonLd } from "./structured-data.ts";

const event: EventFacts = {
	slug: "foss-print",
	title: "FOSS & Print: Open Design Night",
	startsAt: "2026-12-12T10:30:00.000Z",
	endsAt: "2026-12-12T14:00:00.000Z",
	format: "offline",
	venueName: "White Room",
	venueAddress: "Cotton Hill Road, Thiruvananthapuram",
	url: "https://makemyevent.org/event/foss-print",
};

test("structured data can't close its script element", () => {
	const json = eventJsonLd({
		...event,
		title: "</script><script>alert(1)</script>",
		image: null,
		cancelled: false,
		organizer: "Asha",
	});
	assert.doesNotMatch(json, /</);
	assert.equal(JSON.parse(json).name, "</script><script>alert(1)</script>");
});
