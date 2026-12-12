import assert from "node:assert/strict";
import { test } from "node:test";
import { type MailServerInput, readMailServer } from "./mail-server.ts";

const good: MailServerInput = {
	host: " SMTP.Gmail.com. ",
	port: "587",
	username: "club@example.com",
	password: "app password",
	fromAddress: "tickets@example.com",
};

test("a typical server reads, the host tidied", () => {
	const read = readMailServer(good, false);
	assert.ok(read.ok);
	assert.equal(read.value.host, "smtp.gmail.com");
	assert.equal(read.value.port, 587);
});

test("an IP address, a bare word or port 25 is refused", () => {
	for (const host of ["10.0.0.1", "localhost", "smtp", "a..b"]) {
		const read = readMailServer({ ...good, host }, false);
		assert.ok(!read.ok && read.field === "host", host);
	}
	const port = readMailServer({ ...good, port: "25" }, false);
	assert.ok(!port.ok && port.field === "port");
});

test("an empty password keeps the saved one, and needs one saved", () => {
	assert.ok(readMailServer({ ...good, password: "" }, true).ok);
	const read = readMailServer({ ...good, password: "" }, false);
	assert.ok(!read.ok && read.field === "password");
});

test("line breaks never reach a header or the login", () => {
	const user = readMailServer({ ...good, username: "a\r\nb" }, false);
	assert.ok(!user.ok && user.field === "username");
	const from = readMailServer(
		{ ...good, fromAddress: "a@b.com\r\nBcc: x@y.com" },
		false,
	);
	assert.ok(!from.ok && from.field === "fromAddress");
});
