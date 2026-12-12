import assert from "node:assert/strict";
import { test } from "node:test";
import {
	SESSION_IDLE_SECONDS,
	SESSION_MAX_SECONDS,
	sessionEnd,
	signedInAt,
} from "./session-limits.ts";
import { isFreshForSensitive, SENSITIVE_FRESH_MS } from "./two-step.ts";

const now = 2_000_000_000;
const signedIn = (at: number) => ({
	amr: [
		{ method: "totp", timestamp: at + 60 },
		{ method: "oauth", timestamp: at },
	],
});

test("signed in at: the first way it proved who it is", () => {
	assert.equal(signedInAt(signedIn(100)), 100);
	assert.equal(signedInAt({}), null);
	assert.equal(signedInAt({ amr: [{ method: "otp" }] }), null);
});

test("a session ends 30 days after signing in, however active", () => {
	assert.equal(
		sessionEnd(signedIn(now - SESSION_MAX_SECONDS), null, now),
		null,
	);
	assert.equal(
		sessionEnd(signedIn(now - SESSION_MAX_SECONDS - 1), null, now),
		"too_old",
	);
});

test("a session ends after 7 days unused, measured from the old token", () => {
	const current = signedIn(now - 10 * 24 * 60 * 60);
	assert.equal(
		sessionEnd(current, { exp: now - SESSION_IDLE_SECONDS }, now),
		null,
	);
	assert.equal(
		sessionEnd(current, { exp: now - SESSION_IDLE_SECONDS - 1 }, now),
		"idle",
	);
	// No expired token came in: in use, nothing to measure.
	assert.equal(sessionEnd(current, null, now), null);
	assert.equal(sessionEnd(current, { exp: "soon" }, now), null);
});

test("a token without sign-in times is not ended for age", () => {
	assert.equal(sessionEnd({}, null, now), null);
});

test("sensitive actions take a code from the last two hours", () => {
	const at = new Date(now * 1000);
	const ago = (ms: number) => new Date(at.getTime() - ms);
	assert.equal(
		isFreshForSensitive(
			{ aal: "aal2", codeGivenAt: ago(SENSITIVE_FRESH_MS - 1) },
			at,
		),
		true,
	);
	assert.equal(
		isFreshForSensitive(
			{ aal: "aal2", codeGivenAt: ago(SENSITIVE_FRESH_MS) },
			at,
		),
		false,
	);
	assert.equal(
		isFreshForSensitive({ aal: "aal1", codeGivenAt: ago(1) }, at),
		false,
	);
	assert.equal(
		isFreshForSensitive({ aal: "aal2", codeGivenAt: null }, at),
		false,
	);
});
