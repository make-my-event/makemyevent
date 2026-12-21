import assert from "node:assert/strict";
import { test } from "node:test";
import {
	type RefundEmail,
	refundHtml,
	refundSubject,
	refundText,
} from "./refund-email.ts";

const base: RefundEmail = {
	reason: "organizer",
	eventTitle: "Design <Meetup>",
	when: "Sat, Dec 12, 2026, 10:00 AM",
	purchaserName: "Asha Rao",
	amountMinor: 52000n,
	guests: ["Asha Rao"],
	whole: true,
};

test("an organiser's refund says how much, for whom, and when it lands", () => {
	const text = refundText(base);
	assert.equal(refundSubject(base), "Refund on its way: Design <Meetup>");
	assert.match(text, /^Hi Asha,/);
	assert.match(text, /refunded ₹520 to you/);
	assert.match(text, /Place refunded: Asha Rao\./);
	assert.match(text, /That pass won't be accepted/);
	assert.match(text, /5 to 7 working days/);
	assert.doesNotMatch(text, /other places/);
});

test("part of a group keeps the rest", () => {
	const text = refundText({ ...base, guests: ["Ravi", "Meena"], whole: false });
	assert.match(text, /Places refunded: Ravi, Meena\./);
	assert.match(text, /Those passes/);
	assert.match(text, /other places on this booking stay/);
});

test("a cancelled event and a place that had gone say why", () => {
	const cancelled = { ...base, reason: "event_cancelled" as const };
	assert.equal(
		refundSubject(cancelled),
		"Cancelled and refunded: Design <Meetup>",
	);
	assert.match(refundText(cancelled), /planned for Sat, Dec 12.*cancelled/);
	const full = { ...base, reason: "no_place" as const };
	assert.equal(refundSubject(full), "Refunded: Design <Meetup> was full");
	assert.match(refundText(full), /last places were taken/);
	assert.doesNotMatch(refundText(full), /pass/);
});

test("the HTML escapes what organisers and buyers typed", () => {
	const html = refundHtml({ ...base, guests: ['<img src=x onerror="1">'] });
	assert.doesNotMatch(html, /<img src=x/);
	assert.match(html, /Design &lt;Meetup&gt;/);
	assert.match(html, /&lt;img src=x/);
});
