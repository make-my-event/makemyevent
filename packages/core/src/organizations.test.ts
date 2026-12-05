import assert from "node:assert/strict";
import { test } from "node:test";
import {
	createOrganizationInput,
	handleFromName,
	numberedHandle,
	orgHandle,
	RESERVED_HANDLES,
	updateOrganizationInput,
} from "./organizations.ts";

const UUID = "3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b";

test("handleFromName makes a readable handle", () => {
	assert.equal(handleFromName("Kochi Design Guild!"), "kochi-design-guild");
	assert.equal(handleFromName("  Café   Club  "), "cafe-club");
	assert.equal(handleFromName("ನಮಸ್ಕಾರ"), "");
	assert.equal(handleFromName("AB"), "");
	assert.equal(handleFromName("Events"), "events-2");
	assert.ok(handleFromName("a".repeat(100)).length <= 30);
});

test("numberedHandle counts up and stays within length", () => {
	assert.equal(numberedHandle("guild", 1), "guild");
	assert.equal(numberedHandle("guild", 2), "guild-2");
	const long = numberedHandle("a".repeat(30), 12);
	assert.equal(long.length, 30);
	assert.ok(long.endsWith("-12"));
});

test("orgHandle lowercases and holds the shape", () => {
	assert.equal(orgHandle.parse("  GDG-Cusat "), "gdg-cusat");
	for (const bad of [
		"ab",
		"a--b",
		"-abc",
		"abc-",
		"ab c",
		"a_b",
		"a".repeat(31),
	])
		assert.equal(orgHandle.safeParse(bad).success, false, bad);
});

test("reserved handles are refused", () => {
	for (const word of ["dashboard", "events", "event", "api", "signin", "t-x"])
		assert.equal(
			orgHandle.safeParse(word).success,
			!RESERVED_HANDLES.has(word),
			word,
		);
});

test("createOrganizationInput needs only a name and handle", () => {
	const parsed = createOrganizationInput.parse({
		name: "  Kochi Design Guild ",
		handle: "kochi-design-guild",
		handleTyped: false,
		kind: "",
		city: "  ",
		tagline: null,
		parentId: "",
	});
	assert.deepEqual(parsed, {
		name: "Kochi Design Guild",
		handle: "kochi-design-guild",
		handleTyped: false,
		kind: null,
		city: null,
		tagline: null,
		parentId: null,
	});
});

test("createOrganizationInput checks the optional fields", () => {
	const base = { name: "Guild", handle: "guild", handleTyped: true };
	assert.equal(
		createOrganizationInput.safeParse({ ...base, kind: "club" }).success,
		false,
	);
	assert.equal(
		createOrganizationInput.safeParse({ ...base, tagline: "x".repeat(161) })
			.success,
		false,
	);
	assert.equal(
		createOrganizationInput.safeParse({ ...base, parentId: "nope" }).success,
		false,
	);
	assert.equal(
		createOrganizationInput.parse({
			...base,
			kind: "college_club",
			parentId: UUID,
		}).parentId,
		UUID,
	);
	assert.equal(
		createOrganizationInput.safeParse({ ...base, name: " " }).success,
		false,
	);
});

test("updateOrganizationInput takes the profile without an address", () => {
	const parsed = updateOrganizationInput.parse({
		name: "  Guild ",
		handle: "sneaked-in",
		kind: "",
		city: "",
		tagline: " Makers ",
		parentId: UUID,
	});
	assert.deepEqual(parsed, {
		name: "Guild",
		kind: null,
		city: null,
		tagline: "Makers",
		parentId: UUID,
	});
	assert.equal(
		updateOrganizationInput.safeParse({ name: " ", kind: null }).success,
		false,
	);
});
