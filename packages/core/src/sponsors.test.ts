import assert from "node:assert/strict";
import { test } from "node:test";
import {
	isSponsorLogoPath,
	readSponsor,
	readSponsorTier,
	sponsorLinkLabel,
} from "./sponsors.ts";

const ev = "0b4f2c9e-6d1a-4c3b-9e8f-1a2b3c4d5e6f";
const tier = "1c5a3d0f-7e2b-4d4c-8f9a-2b3c4d5e6f70";
const logo = `events/${ev}/sponsor-2d6b4e1a-8f3c-4e5d-9a0b-3c4d5e6f7081.webp`;
const base = { tierId: tier, name: "Acme", url: "", logoPath: null };

test("a tier needs a name and a size", () => {
	assert.deepEqual(readSponsorTier({ name: "  Gold  ", size: "large" }), {
		ok: true,
		value: { name: "Gold", size: "large" },
	});
	assert.equal(readSponsorTier({ name: " ", size: "large" }).ok, false);
	assert.equal(readSponsorTier({ name: "Gold", size: "huge" }).ok, false);
	assert.equal(
		readSponsorTier({ name: "x".repeat(41), size: "small" }).ok,
		false,
	);
});

test("a name alone is a sponsor", () => {
	assert.deepEqual(readSponsor(ev, base), {
		ok: true,
		value: { tierId: tier, name: "Acme", url: null, logoPath: null },
	});
});

test("a typed address becomes https", () => {
	const read = readSponsor(ev, { ...base, url: "acme.com" });
	assert.ok(read.ok);
	assert.equal(read.value.url, "https://acme.com");
});

test("http, javascript and nonsense are refused", () => {
	for (const url of ["http://acme.com", "javascript:alert(1)", "not a site"]) {
		const read = readSponsor(ev, { ...base, url });
		assert.equal(read.ok, false, url);
		if (!read.ok) assert.equal(read.field, "url");
	}
});

test("only this event's sponsor logos", () => {
	assert.equal(isSponsorLogoPath(ev, logo), true);
	assert.equal(readSponsor(ev, { ...base, logoPath: logo }).ok, true);
	const other = logo.replace(ev, tier);
	assert.equal(isSponsorLogoPath(ev, other), false);
	assert.equal(isSponsorLogoPath(ev, `events/${ev}/poster-x`), false);
	assert.equal(readSponsor(ev, { ...base, logoPath: other }).ok, false);
});

test("an empty name is refused", () => {
	const read = readSponsor(ev, { ...base, name: "   " });
	assert.equal(read.ok, false);
});

test("a link reads as its site", () => {
	assert.equal(sponsorLinkLabel("https://www.acme.com/about"), "acme.com");
});
