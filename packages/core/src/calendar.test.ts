import assert from "node:assert/strict";
import { test } from "node:test";
import {
	type CalendarEvent,
	googleCalendarUrl,
	icsFile,
	icsFileName,
	outlookCalendarUrl,
} from "./calendar.ts";

const event: CalendarEvent = {
	id: "bbbbbbbb-0000-4000-8000-000000000001",
	title: "Exodia 4.0; Day 1, Kochi",
	startsAt: "2027-02-06T04:00:00.000Z",
	endsAt: "2027-02-07T11:30:00.000Z",
	url: "https://makemyevent.org/event/exodia",
	location: "College of Engineering, Chengannur",
	summary: "Two days of talks.\nBring a laptop.",
};

test("Google gets the title, UTC times, details and place", () => {
	const url = new URL(googleCalendarUrl(event));
	assert.equal(
		url.origin + url.pathname,
		"https://calendar.google.com/calendar/render",
	);
	assert.equal(url.searchParams.get("action"), "TEMPLATE");
	assert.equal(url.searchParams.get("text"), event.title);
	assert.equal(
		url.searchParams.get("dates"),
		"20270206T040000Z/20270207T113000Z",
	);
	assert.equal(url.searchParams.get("location"), event.location);
	assert.match(
		url.searchParams.get("details") ?? "",
		/Bring a laptop\.\n\nhttps:\/\/makemyevent\.org\/event\/exodia$/,
	);
});

test("Outlook gets ISO times; no place leaves it out", () => {
	const url = new URL(outlookCalendarUrl({ ...event, location: null }));
	assert.equal(url.hostname, "outlook.live.com");
	assert.equal(url.searchParams.get("startdt"), "2027-02-06T04:00:00.000Z");
	assert.equal(url.searchParams.get("enddt"), "2027-02-07T11:30:00.000Z");
	assert.equal(url.searchParams.has("location"), false);
});

test("no end, or an end before the start, is one hour", () => {
	for (const endsAt of [null, "2027-02-06T03:00:00.000Z"]) {
		const url = new URL(googleCalendarUrl({ ...event, endsAt }));
		assert.equal(
			url.searchParams.get("dates"),
			"20270206T040000Z/20270206T050000Z",
		);
	}
});

test("the .ics file follows RFC 5545: CRLF, escapes, folded lines", () => {
	const ics = icsFile(
		{ ...event, summary: "x".repeat(200) },
		new Date("2026-12-29T10:00:00.000Z"),
	);
	assert.ok(ics.endsWith("\r\n"));
	assert.doesNotMatch(ics.replace(/\r\n/g, ""), /\r|\n/);
	const lines = ics.split("\r\n");
	for (const line of lines)
		assert.ok(new TextEncoder().encode(line).length <= 75, line);
	assert.ok(lines.includes("SUMMARY:Exodia 4.0\\; Day 1\\, Kochi"));
	assert.ok(lines.includes("DTSTART:20270206T040000Z"));
	assert.ok(lines.includes("DTEND:20270207T113000Z"));
	assert.ok(lines.includes("DTSTAMP:20261229T100000Z"));
	assert.ok(lines.includes(`UID:${event.id}@makemyevent.org`));
	assert.ok(lines.includes("LOCATION:College of Engineering\\, Chengannur"));
	// A folded line comes back whole when unfolded.
	const unfolded = ics.replace(/\r\n /g, "");
	assert.ok(
		unfolded.includes(
			`DESCRIPTION:${"x".repeat(200)}\\n\\nhttps://makemyevent.org/event/exodia`,
		),
	);
});

test("folding never splits a multi-byte character", () => {
	const ics = icsFile({ ...event, title: "ഓണം ".repeat(30) });
	for (const line of ics.split("\r\n")) {
		assert.ok(new TextEncoder().encode(line).length <= 75);
		assert.doesNotMatch(line, /�/);
	}
	assert.ok(ics.replace(/\r\n /g, "").includes(`SUMMARY:${"ഓണം ".repeat(30)}`));
});

test("file names are plain", () => {
	assert.equal(
		icsFileName("Winter Build: Hackathon 2027!"),
		"winter-build-hackathon-2027.ics",
	);
	assert.equal(icsFileName("ഓണം"), "event.ics");
	assert.equal(icsFileName("Café Meetup"), "cafe-meetup.ics");
});
