import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_REDIRECT, safeRedirectPath } from "./safe-redirect.ts";

test("keeps ordinary paths on this site", () => {
	assert.equal(safeRedirectPath("/events"), "/events");
	assert.equal(
		safeRedirectPath("/events/42?tab=tickets#top"),
		"/events/42?tab=tickets#top",
	);
});

test("falls back when nothing is given", () => {
	assert.equal(safeRedirectPath(null), DEFAULT_REDIRECT);
	assert.equal(safeRedirectPath(undefined), DEFAULT_REDIRECT);
	assert.equal(safeRedirectPath(""), DEFAULT_REDIRECT);
});

test("never sends someone back into sign-in, its second step included", () => {
	for (const path of [
		"/signin",
		"/signin?next=/events",
		"/signin/verify",
		"/signin/setup?next=/dashboard",
		"/signin/recovery",
		"/auth/confirm",
		"/auth/callback?code=1",
		"/dashboard/../signin/verify",
	])
		assert.equal(safeRedirectPath(path), DEFAULT_REDIRECT, path);
	assert.equal(safeRedirectPath("/signin-help"), "/signin-help");
	assert.equal(safeRedirectPath("/account/security"), "/account/security");
});

test("refuses other sites, however they are written", () => {
	for (const bad of [
		"https://evil.example",
		"http://evil.example/path",
		"//evil.example",
		"/\\evil.example",
		"/\\/evil.example",
		"javascript:alert(1)",
		"data:text/html,hi",
		"evil.example",
		" /events",
		"/events\n/evil",
		"/\t/evil.example",
	]) {
		assert.equal(
			safeRedirectPath(bad),
			DEFAULT_REDIRECT,
			`should refuse ${JSON.stringify(bad)}`,
		);
	}
});

test("never loops back into the sign-in flow", () => {
	assert.equal(safeRedirectPath("/signin"), DEFAULT_REDIRECT);
	assert.equal(safeRedirectPath("/signin?next=/events"), DEFAULT_REDIRECT);
	assert.equal(safeRedirectPath("/auth/callback"), DEFAULT_REDIRECT);
});

test("refuses absurdly long values", () => {
	assert.equal(safeRedirectPath(`/${"a".repeat(600)}`), DEFAULT_REDIRECT);
});

test("dot segments can't normalise into another site", () => {
	for (const bad of [
		"/.//evil.example",
		"/..//evil.example",
		"/%2e//evil.example",
		"/%2E%2E//evil.example",
		"/a/..//evil.example",
		"/./\\evil.example",
	]) {
		assert.equal(safeRedirectPath(bad), DEFAULT_REDIRECT, bad);
	}
	// What it returns is safe to check again: it comes back the same.
	for (const path of ["/events/./42", "/a/../events", "/%2e/events"]) {
		const once = safeRedirectPath(path);
		assert.equal(safeRedirectPath(once), once, path);
	}
});

test("a doubly encoded path read back from the cookie stays on this site", () => {
	// The form stores what it checked; Next encodes and decodes the cookie,
	// and the callback reads that value as it is, never decoding it again.
	const stored = safeRedirectPath("/%252e//evil.example");
	const read = safeRedirectPath(decodeURIComponent(encodeURIComponent(stored)));
	assert.ok(!read.startsWith("//"), read);
	assert.equal(
		new URL(read, "https://makemyevent.org/auth/callback").origin,
		"https://makemyevent.org",
	);
});
