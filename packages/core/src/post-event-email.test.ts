import assert from "node:assert/strict";
import { test } from "node:test";
import {
	fillIn,
	POST_EMAIL_DEFAULTS,
	POST_EMAIL_TEXT_MAX,
	postEmailContent,
	postEmailSubject,
} from "./post-event-email.ts";

const base = POST_EMAIL_DEFAULTS.thank_you.content;

test("the ready-made emails pass their own checks", () => {
	for (const kind of ["thank_you", "missed"] as const) {
		assert.ok(
			postEmailContent.safeParse(POST_EMAIL_DEFAULTS[kind].content).success,
		);
		assert.ok(
			postEmailSubject.safeParse(POST_EMAIL_DEFAULTS[kind].subject).success,
		);
	}
});

test("an unknown fill-in is refused", () => {
	assert.equal(postEmailSubject.safeParse("Hi {password}").success, false);
	assert.equal(
		postEmailContent.safeParse({ ...base, heading: "Hi {email}" }).success,
		false,
	);
});

test("links and buttons must be https", () => {
	for (const href of [
		"http://x.com",
		"javascript:alert(1)",
		"https://a b",
		"data:text/html,x",
	])
		assert.equal(
			postEmailContent.safeParse({
				...base,
				paragraphs: [[{ text: "x", href }]],
			}).success,
			false,
			href,
		);
	assert.equal(
		postEmailContent.safeParse({
			...base,
			button: { label: "Photos", url: "javascript:x" },
		}).success,
		false,
	);
	assert.ok(
		postEmailContent.safeParse({
			...base,
			button: {
				label: "See the photos",
				url: "https://photos.example.com/a?b=1",
			},
		}).success,
	);
});

test("no HTML fields, empty runs or control characters", () => {
	assert.equal(
		postEmailContent.safeParse({ ...base, html: "<b>" }).success,
		false,
	);
	assert.equal(
		postEmailContent.safeParse({ ...base, paragraphs: [[{ text: "" }]] })
			.success,
		false,
	);
	assert.equal(
		postEmailContent.safeParse({ ...base, signoff: "a\u0007b" }).success,
		false,
	);
	assert.equal(
		postEmailContent.safeParse({ ...base, heading: "a\nb" }).success,
		false,
	);
	assert.ok(
		postEmailContent.safeParse({
			...base,
			paragraphs: [[{ text: "line\nbreak" }]],
		}).success,
	);
});

test("the whole message has a length limit", () => {
	const run = { text: "x".repeat(1000) };
	const paragraphs = Array.from({ length: 5 }, () => [run]);
	assert.ok(5000 > POST_EMAIL_TEXT_MAX);
	assert.equal(
		postEmailContent.safeParse({ ...base, paragraphs }).success,
		false,
	);
});

test("fill-ins are filled, and never left raw", () => {
	assert.equal(
		fillIn("Thanks, {guest_name}! {event_title} {nope}", {
			guest_name: "Asha",
			event_title: "Demo Day",
		}),
		"Thanks, Asha! Demo Day ",
	);
	assert.equal(fillIn("Team {hosted_by}", {}), "Team ");
});
