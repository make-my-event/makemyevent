import assert from "node:assert/strict";
import { test } from "node:test";
import {
	type ApplicationEmail,
	applicationHtml,
	applicationSubject,
	applicationText,
} from "./application-email.ts";

const base: ApplicationEmail = {
	kind: "received",
	eventTitle: "Design <Meetup>",
	ticketName: "Pro",
	when: "Sat, Dec 12, 2026, 10:00 AM",
	url: "https://makemyevent.org/t/abc",
};

test("received says it's with the host, and how a paid one is paid", () => {
	assert.equal(
		applicationSubject(base),
		"Application received: Design <Meetup>",
	);
	assert.match(applicationText(base), /is with the host/);
	assert.match(applicationText(base), /your pass comes by email/);
	assert.match(
		applicationText({ ...base, payLater: true }),
		/a link to pay for your place/,
	);
	assert.match(applicationText(base), /https:\/\/makemyevent\.org\/t\/abc/);
});

test("rejected gives the reason, and the way back only when allowed", () => {
	const no = { ...base, kind: "rejected" as const, reason: "Full <now>" };
	assert.equal(
		applicationSubject(no),
		"Your application for Design <Meetup> wasn't accepted",
	);
	assert.match(applicationText(no), /Their reason:\nFull <now>/);
	assert.doesNotMatch(applicationText(no), /apply again/);
	assert.match(applicationText(no), /See your application:/);
	const again = { ...no, resubmit: true };
	assert.match(applicationText(again), /change your answers and apply again/);
	assert.match(applicationText(again), /Change your answers:/);
	assert.doesNotMatch(applicationText({ ...no, reason: null }), /reason/);
});

test("html escapes the event's name and the reason", () => {
	const html = applicationHtml({
		...base,
		kind: "rejected",
		reason: "<b>no</b>",
	});
	assert.match(html, /Design &lt;Meetup&gt;/);
	assert.match(html, /&lt;b&gt;no&lt;\/b&gt;/);
	assert.doesNotMatch(html, /<b>no<\/b>/);
});
