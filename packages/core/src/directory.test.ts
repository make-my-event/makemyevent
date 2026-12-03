import assert from "node:assert/strict";
import { test } from "node:test";
import {
	DIRECTORY_DEFAULTS,
	directoryQuery,
	isFiltered,
	readDirectoryFilters,
} from "./directory.ts";

test("the plain address reads as the defaults, and writes back as nothing", () => {
	const filters = readDirectoryFilters({});
	assert.deepEqual(filters, DIRECTORY_DEFAULTS);
	assert.equal(directoryQuery(filters), "");
	assert.equal(isFiltered(filters), false);
});

test("filters survive a round trip through the address", () => {
	const raw = {
		q: "chess",
		range: "weekend",
		format: "in-person",
		price: "free",
		city: "Kochi",
		sort: "newest",
		available: "1",
		view: "compact",
		page: "3",
	};
	const filters = readDirectoryFilters(raw);
	const query = directoryQuery(filters);
	assert.equal(
		query,
		"?q=chess&range=weekend&format=in-person&price=free&city=Kochi&sort=newest&available=1&view=compact&page=3",
	);
	const back = readDirectoryFilters(
		Object.fromEntries(new URLSearchParams(query.slice(1))),
	);
	assert.deepEqual(back, filters);
	assert.equal(isFiltered(filters), true);
});

test("unknown or hostile values fall back instead of failing the page", () => {
	const filters = readDirectoryFilters({
		time: "future",
		format: ["online", "in-person"],
		price: "cheap",
		page: "-4",
		q: `  a\u0000b   ${"x".repeat(300)}`,
		available: "yes",
	});
	assert.equal(filters.time, "upcoming");
	assert.equal(filters.format, "online");
	assert.equal(filters.price, "all");
	assert.equal(filters.page, 1);
	assert.equal(filters.available, false);
	assert.ok(filters.q.startsWith("ab x"));
	assert.equal(filters.q.length, 100);
	assert.equal(readDirectoryFilters({ page: "99999" }).page, 1);
	assert.equal(readDirectoryFilters({ page: "1000" }).page, 1000);
});

test("past events take no date range", () => {
	const filters = readDirectoryFilters({ time: "past", range: "weekend" });
	assert.equal(filters.range, "any");
	assert.equal(directoryQuery(filters), "?time=past");
});
