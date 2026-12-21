import assert from "node:assert/strict";
import { test } from "node:test";
import {
	allowanceText,
	type InviteMail,
	overLimitText,
} from "./invite-mail.ts";

const org = (
	left: number,
	verified = false,
): Extract<InviteMail, { kind: "limited" }> => ({
	kind: "limited",
	inOrg: true,
	verified,
	limit: verified ? 500 : 15,
	left,
	paused: false,
});

test("an own mail server has no limit line", () => {
	assert.equal(allowanceText({ kind: "own-server" }), null);
});

test("what's left, and how to get more", () => {
	assert.match(allowanceText(org(1)) ?? "", /^You can email 1 person more/);
	assert.match(
		allowanceText(org(12)) ?? "",
		/12 people more.*until your organization is verified/,
	);
	assert.match(allowanceText(org(0)) ?? "", /^No invite emails left/);
	assert.match(allowanceText(org(480, true)) ?? "", /can send 500 a week\.$/);
	assert.match(
		allowanceText({ ...org(3), inOrg: false }) ?? "",
		/Host it under an organization/,
	);
});

test("refused over the limit says what's left", () => {
	assert.match(
		overLimitText(org(5), 8),
		/^You can email 5 people more this week, not 8\./,
	);
	assert.match(overLimitText(org(0), 1), /used up \(15 a week\)/);
	assert.doesNotMatch(overLimitText(org(0, true), 1), /verify/);
});

test("a paused sender is told why, whatever is left", () => {
	assert.match(
		allowanceText({ ...org(10), paused: true }) ?? "",
		/^Invite emails are paused/,
	);
});
