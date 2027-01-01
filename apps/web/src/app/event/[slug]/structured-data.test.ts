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

test("a main event lists its sub-events; a sub-event names its main event", () => {
	const main = JSON.parse(
		eventJsonLd({
			...event,
			image: null,
			cancelled: false,
			organizer: null,
			subEvents: [
				{
					title: "Hackathon</script>",
					url: "https://makemyevent.org/event/hack",
					startsAt: "2026-12-12T11:00:00.000Z",
				},
			],
		}),
	);
	assert.deepEqual(main.subEvent, [
		{
			"@type": "Event",
			name: "Hackathon</script>",
			url: "https://makemyevent.org/event/hack",
			startDate: "2026-12-12T11:00:00.000Z",
		},
	]);
	assert.equal(main.superEvent, undefined);
	const sub = JSON.parse(
		eventJsonLd({
			...event,
			image: null,
			cancelled: false,
			organizer: null,
			subEvents: [],
			superEvent: { title: "Fest", url: "https://makemyevent.org/event/fest" },
		}),
	);
	assert.equal(sub.subEvent, undefined);
	assert.deepEqual(sub.superEvent, {
		"@type": "Event",
		name: "Fest",
		url: "https://makemyevent.org/event/fest",
	});
});
