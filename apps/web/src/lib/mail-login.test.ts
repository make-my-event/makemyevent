import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import type { lookup } from "node:dns/promises";
import { test } from "node:test";
import {
	fromName,
	isReserved,
	openLogin,
	reach,
	savedPassword,
	sealLogin,
} from "./mail-login.ts";

const key = randomBytes(32);
const login = {
	host: "smtp.example.com",
	port: 587 as const,
	username: "club@example.com",
	password: "app password",
};

test("a sealed login opens with the key, and only with it", () => {
	const sealed = sealLogin(key, login);
	assert.match(sealed, /^p1\./);
	assert.ok(!sealed.includes("app password"));
	assert.deepEqual(openLogin(key, sealed), login);
	assert.equal(openLogin(randomBytes(32), sealed), null);
	assert.equal(openLogin(key, "p1.nonsense"), null);
});

test("private, loopback and reserved addresses are refused", () => {
	for (const address of [
		"127.0.0.1",
		"10.1.2.3",
		"172.16.0.1",
		"192.168.1.1",
		"169.254.169.254",
		"100.64.0.1",
		"0.0.0.0",
		"::1",
		"fd00::1",
		"fe80::1",
		"::ffff:127.0.0.1",
		"::ffff:10.0.0.1",
	])
		assert.ok(isReserved(address), address);
	for (const address of ["142.250.4.108", "2607:f8b0:4023:c06::6c"])
		assert.ok(!isReserved(address), address);
});

const answers = (...addresses: string[]) =>
	(async () =>
		addresses.map((address) => ({
			address,
			family: 4,
		}))) as unknown as typeof lookup;

test("a name that answers with any private address is refused", async () => {
	const refused = await reach(
		"smtp.example.com",
		answers("8.8.8.8", "10.0.0.5"),
	);
	assert.ok(!refused.ok);
	const found = await reach("smtp.example.com", answers("8.8.8.8"));
	assert.deepEqual(found, { ok: true, address: "8.8.8.8" });
	const none = await reach("smtp.example.com", answers());
	assert.ok(!none.ok);
});

test("an organization's name can't break the From line", () => {
	assert.equal(fromName('Club "A" <x>\r\nBcc: y'), "Club A x Bcc: y");
});

test("a saved password is reused only for its own server and username", () => {
	const saved = {
		host: "smtp.club.example",
		port: 587 as const,
		username: "tickets@club.example",
		password: "the-owners-secret",
	};
	const same = {
		host: "SMTP.club.example",
		port: 587 as const,
		username: saved.username,
	};
	assert.equal(savedPassword(saved, same), "the-owners-secret");
	assert.equal(
		savedPassword(saved, { ...same, host: "smtp.attacker.example" }),
		undefined,
	);
	assert.equal(savedPassword(saved, { ...same, port: 2525 }), undefined);
	assert.equal(
		savedPassword(saved, { ...same, username: "other@club.example" }),
		undefined,
	);
	assert.equal(savedPassword(null, same), undefined);
});
