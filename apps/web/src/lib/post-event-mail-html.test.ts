import assert from "node:assert/strict";
import { test } from "node:test";
import {
	POST_EMAIL_DEFAULTS,
	type PostEmailContent,
} from "@makemyevent/core/post-event-email";
import {
	type PostEmailParts,
	postEmailHtml,
	postEmailSubjectLine,
	postEmailText,
} from "./post-event-mail-html.ts";

const VALUES = {
	guest_name: "Asha <Rao>",
	event_title: "Night & Day",
	event_date: "Dec 3, 2026",
	hosted_by: "Code Club",
};

function parts(over: Partial<PostEmailParts> = {}): PostEmailParts {
	return {
		...POST_EMAIL_DEFAULTS.thank_you,
		values: VALUES,
		eventTitle: "Night & Day",
		logoUrl: null,
		unsubscribeUrl: "https://makemyevent.org/u/U1.abc",
		test: false,
		ratingUrl: null,
		...over,
	};
}

test("fill-ins are filled and escaped, never left as {…}", () => {
	const html = postEmailHtml(parts());
	assert.match(html, /Thanks for coming, Asha &lt;Rao&gt;!/);
	assert.match(html, /Team Code Club/);
	assert.doesNotMatch(html, /\{[a-z_]+\}/);
	assert.doesNotMatch(html, /<Rao>/);
	assert.equal(
		postEmailSubjectLine(parts()),
		"Thanks for coming to Night & Day",
	);
});

test("a missing value is left out", () => {
	const html = postEmailHtml(parts({ values: { ...VALUES, hosted_by: "" } }));
	assert.match(html, />Team<\/p>/);
	assert.doesNotMatch(html, /hosted_by/);
});

test("bold, links, line breaks and the button come out as written", () => {
	const content: PostEmailContent = {
		heading: "Hi",
		paragraphs: [
			[
				{ text: "Photos " },
				{ text: "here", bold: true, href: "https://example.com/p?a=1&b=2" },
				{ text: "\nsoon" },
			],
		],
		button: { label: "See the photos", url: "https://example.com/" },
		signoff: "",
	};
	const html = postEmailHtml(parts({ content }));
	assert.match(
		html,
		/<a href="https:\/\/example.com\/p\?a=1&amp;b=2"[^>]*><strong>here<\/strong><\/a><br>soon/,
	);
	assert.match(html, /href="https:\/\/example.com\/"[^>]*>See the photos<\/a>/);
	const text = postEmailText(parts({ content }));
	assert.match(text, /Photos here \(https:\/\/example.com\/p\?a=1&b=2\)\nsoon/);
	assert.match(text, /See the photos: https:\/\/example.com\//);
});

test("every email carries the unsubscribe link; a test says so", () => {
	assert.match(
		postEmailHtml(parts()),
		/href="https:\/\/makemyevent.org\/u\/U1.abc"/,
	);
	assert.match(
		postEmailText(parts()),
		/Unsubscribe: https:\/\/makemyevent.org\/u\/U1.abc/,
	);
	assert.match(postEmailHtml(parts({ test: true })), /This is a test/);
	assert.match(postEmailSubjectLine(parts({ test: true })), /^\[Test\] /);
});

test("a subject never carries a line break into the header", () => {
	assert.equal(
		postEmailSubjectLine(parts({ subject: "Thanks   for\tcoming" })),
		"Thanks for coming",
	);
});

test("the rating question appears only when asked, with five escaped links", () => {
	assert.doesNotMatch(postEmailHtml(parts()), /How was/);
	assert.doesNotMatch(postEmailText(parts()), /How was/);
	const url = "https://makemyevent.org/f/F1.abc";
	const html = postEmailHtml(parts({ ratingUrl: url }));
	assert.match(html, /How was Night &amp; Day\?/);
	for (let n = 1; n <= 5; n++)
		assert.match(
			html,
			new RegExp(`href="https://makemyevent.org/f/F1.abc\\?r=${n}"`),
		);
	assert.doesNotMatch(html, /\?r=6/);
	const text = postEmailText(parts({ ratingUrl: url }));
	assert.match(text, /5 Great: https:\/\/makemyevent.org\/f\/F1.abc\?r=5/);
});
