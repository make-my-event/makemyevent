import assert from "node:assert/strict";
import { test } from "node:test";
import { singleFlight } from "./single-flight.ts";

/** Work that finishes only when told, counting how often it started. */
function gated<T>(value: T) {
	let starts = 0;
	let release!: () => void;
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	return {
		work: async () => {
			starts++;
			await gate;
			return value;
		},
		starts: () => starts,
		release,
	};
}

test("callers that arrive together share one run", async () => {
	const shared = singleFlight();
	const w = gated(42);
	const answers = Promise.all(
		Array.from({ length: 200 }, () => shared("places:e1", w.work)),
	);
	w.release();
	assert.deepEqual(new Set(await answers), new Set([42]));
	assert.equal(w.starts(), 1);
});

test("different keys run apart", async () => {
	const shared = singleFlight();
	const a = gated("a");
	const b = gated("b");
	const both = Promise.all([shared("a", a.work), shared("b", b.work)]);
	a.release();
	b.release();
	assert.deepEqual(await both, ["a", "b"]);
	assert.equal(a.starts() + b.starts(), 2);
});

test("a finished run is not reused: the next caller starts afresh", async () => {
	const shared = singleFlight();
	let starts = 0;
	const work = async () => ++starts;
	assert.equal(await shared("k", work), 1);
	assert.equal(await shared("k", work), 2);
});

test("a failure reaches everyone waiting, and the next call tries again", async () => {
	const shared = singleFlight();
	let starts = 0;
	const failing = async () => {
		starts++;
		throw new Error("database away");
	};
	const results = await Promise.allSettled([
		shared("k", failing),
		shared("k", failing),
	]);
	assert.deepEqual(
		results.map((r) => r.status),
		["rejected", "rejected"],
	);
	assert.equal(starts, 1);
	assert.equal(await shared("k", async () => "back"), "back");
});
