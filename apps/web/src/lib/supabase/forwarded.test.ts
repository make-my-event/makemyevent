import assert from "node:assert/strict";
import { test } from "node:test";
import { forwardedHeaders } from "./forwarded.ts";

const from = (headers: Record<string, string>) => (name: string) =>
	headers[name] ?? null;

test("Supabase hears the visitor's browser, and on Vercel their address", () => {
	assert.deepEqual(
		forwardedHeaders(
			from({
				"user-agent": "Mozilla/5.0 (iPhone)",
				"x-real-ip": "49.37.10.20",
			}),
			true,
		),
		{ "User-Agent": "Mozilla/5.0 (iPhone)", "X-Forwarded-For": "49.37.10.20" },
	);
	// Off Vercel, nobody vouches for an address.
	assert.deepEqual(
		forwardedHeaders(
			from({ "user-agent": "Mozilla/5.0", "x-real-ip": "1.2.3.4" }),
			false,
		),
		{ "User-Agent": "Mozilla/5.0" },
	);
	// Anything that isn't an address is not passed on.
	assert.deepEqual(
		forwardedHeaders(from({ "x-real-ip": "1.2.3.4, 5.6.7.8" }), true),
		{},
	);
	assert.equal(
		forwardedHeaders(from({ "user-agent": "x".repeat(900) }), false)[
			"User-Agent"
		]?.length,
		512,
	);
});
