import assert from "node:assert/strict";
import { test } from "node:test";
import { placeOf } from "./pending-nav-context.ts";

test("the lists, and a pass under the same toolbar", () => {
	assert.deepEqual(placeOf("/dashboard"), { area: "lists", view: "organized" });
	assert.deepEqual(placeOf("/dashboard/attending"), {
		area: "lists",
		view: "attending",
	});
	assert.deepEqual(placeOf("/dashboard/attending/abc"), {
		area: "lists",
		view: "pass",
	});
	assert.equal(placeOf("/dashboard/attending/abc/more"), null);
});

test("an event's section, and the pages below one, ids as *", () => {
	assert.deepEqual(placeOf("/dashboard/fest"), {
		area: "event",
		slug: "fest",
		section: "overview",
		page: "overview",
	});
	const guests = placeOf("/dashboard/fest/guests");
	assert.equal(guests?.area === "event" && guests.page, "guests");
	const thanks = placeOf("/dashboard/fest/post-event/thank-you");
	assert.equal(thanks?.area, "event");
	if (thanks?.area === "event") {
		assert.equal(thanks.section, "post-event");
		assert.equal(thanks.page, "post-event/thank-you");
	}
	const design = placeOf("/dashboard/fest/tickets/8f2a/design");
	assert.equal(design?.area === "event" && design.page, "tickets/*/design");
	const cert = placeOf("/dashboard/fest/post-event/certificates/c1/design");
	assert.equal(
		cert?.area === "event" && cert.page,
		"post-event/certificates/*/design",
	);
});

test("organizations: new, overview and a section", () => {
	assert.deepEqual(placeOf("/dashboard/organizations/new"), {
		area: "org",
		handle: null,
		section: "new",
	});
	assert.deepEqual(placeOf("/dashboard/organizations/club"), {
		area: "org",
		handle: "club",
		section: "",
	});
	assert.deepEqual(placeOf("/dashboard/organizations/club/email"), {
		area: "org",
		handle: "club",
		section: "email",
	});
	assert.equal(placeOf("/dashboard/organizations"), null);
	assert.equal(placeOf("/account/security"), null);
});
