import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { inviteTags, readReport, verifyWebhook } from "./resend-webhook.ts";

// Svix's own example (docs.svix.com/receiving/verifying-payloads/how-manual).
const SVIX = {
	secret: "whsec_plJ3nmyCDGBKInavdOK15jsl", // gitleaks:allow (Svix's published example, not a real key)
	rawBody: '{"event_type":"ping","data":{"success":true}}',
	id: "msg_loFOjxBNrRLzqYUf",
	timestamp: "1731705121",
	signature: "v1,rAvfW3dJ/X/qxhsaXPOyyCGmRKsaKWcsNccKXlIktD0=",
};

test("Svix's published example checks out", () => {
	assert.deepEqual(verifyWebhook({ ...SVIX, now: 1731705121 }), { ok: true });
});

test("any one of several signatures is enough", () => {
	const signature = `v1,AAAA v2,BBBB ${SVIX.signature}`;
	assert.deepEqual(verifyWebhook({ ...SVIX, signature, now: 1731705121 }), {
		ok: true,
	});
});

test("a changed body, id or secret is refused", () => {
	const now = 1731705121;
	for (const change of [
		{ rawBody: `${SVIX.rawBody} ` },
		{ id: "msg_other" },
		{ secret: "whsec_c2VjcmV0" },
	])
		assert.deepEqual(verifyWebhook({ ...SVIX, ...change, now }), {
			ok: false,
			reason: "mismatch",
		});
});

test("old or future timestamps are refused", () => {
	assert.equal(verifyWebhook({ ...SVIX, now: 1731705121 + 301 }).ok, false);
	assert.equal(verifyWebhook({ ...SVIX, now: 1731705121 - 301 }).ok, false);
});

test("missing headers and a malformed secret are refused", () => {
	const now = 1731705121;
	assert.deepEqual(verifyWebhook({ ...SVIX, signature: null, now }), {
		ok: false,
		reason: "missing",
	});
	assert.deepEqual(verifyWebhook({ ...SVIX, secret: "plain", now }), {
		ok: false,
		reason: "secret",
	});
});

const ORG = "dddddddd-0000-4000-8000-000000000001";
const EVENT = "bbbbbbbb-0000-4000-8000-000000000001";

function body(type: string, extra: Record<string, unknown> = {}) {
	return JSON.stringify({
		type,
		created_at: "2026-12-13T00:00:00.000Z",
		data: {
			email_id: "56761188-7520-42d8-8898-ff6fc54ce618",
			to: ["delivered@resend.dev"],
			tags: inviteTags(EVENT, { organizationId: ORG }),
			...extra,
		},
	});
}

test("a spam report on an invite is read with its sender", () => {
	assert.deepEqual(readReport(body("email.complained")), {
		kind: "report",
		report: "complaint",
		emailId: "56761188-7520-42d8-8898-ff6fc54ce618",
		eventId: EVENT,
		organizationId: ORG,
		hostUserId: null,
	});
});

test("only hard bounces count, not suppressed or soft ones", () => {
	const hard = readReport(
		body("email.bounced", {
			bounce: { type: "Permanent", subType: "General" },
		}),
	);
	assert.equal(hard.kind === "report" && hard.report, "bounce");
	for (const bounce of [
		{ type: "Transient", subType: "MailboxFull" },
		{ type: "Permanent", subType: "Suppressed" },
		{ type: "Undetermined", subType: "Undetermined" },
	])
		assert.equal(readReport(body("email.bounced", { bounce })).kind, "other");
});

test("emails that aren't our invites, and other types, are ignored", () => {
	assert.equal(readReport(body("email.delivered")).kind, "other");
	assert.equal(
		readReport(body("email.complained", { tags: { category: "pass" } })).kind,
		"other",
	);
	assert.equal(
		readReport(
			body("email.complained", {
				tags: { kind: "invite", event: EVENT, org: ORG, host: ORG },
			}),
		).kind,
		"other",
	);
	assert.equal(readReport("not json").kind, "bad");
});

test("a body signed with our own secret round-trips", () => {
	const key = Buffer.from("our-test-key");
	const secret = `whsec_${key.toString("base64")}`;
	const rawBody = body("email.complained");
	const signature = `v1,${createHmac("sha256", key)
		.update(`msg_1.1800000000.${rawBody}`)
		.digest("base64")}`;
	assert.deepEqual(
		verifyWebhook({
			rawBody,
			id: "msg_1",
			timestamp: "1800000000",
			signature,
			secret,
			now: 1800000000,
		}),
		{ ok: true },
	);
});

test("a certificate email's delivery, bounce and spam report are read by its issue", () => {
	const ISSUE = "eeeeeeee-0000-4000-8000-000000000001";
	const tags = { kind: "certificate", issue: ISSUE };
	assert.deepEqual(readReport(body("email.delivered", { tags })), {
		kind: "certificate",
		issueId: ISSUE,
		state: "delivered",
	});
	assert.deepEqual(
		readReport(
			body("email.bounced", {
				tags,
				bounce: { type: "Permanent", subType: "Suppressed" },
			}),
		),
		{ kind: "certificate", issueId: ISSUE, state: "bounced" },
	);
	assert.deepEqual(readReport(body("email.complained", { tags })), {
		kind: "certificate",
		issueId: ISSUE,
		state: "complained",
	});
	assert.equal(
		readReport(body("email.bounced", { tags, bounce: { type: "Transient" } }))
			.kind,
		"other",
	);
	assert.equal(
		readReport(
			body("email.delivered", { tags: { kind: "certificate", issue: "x" } }),
		).kind,
		"other",
	);
	assert.equal(readReport(body("email.delivered")).kind, "other");
});

test("a thank-you or sorry email's delivery, bounce and spam report are read by its send", () => {
	const send = "0f8fad5b-d9cb-469f-a165-70867728950e";
	const body = (type: string, extra = {}) =>
		JSON.stringify({
			type,
			data: { tags: { kind: "post_event", send }, ...extra },
		});
	assert.deepEqual(readReport(body("email.delivered")), {
		kind: "post_event",
		sendId: send,
		state: "delivered",
	});
	assert.deepEqual(
		readReport(body("email.bounced", { bounce: { type: "Permanent" } })),
		{ kind: "post_event", sendId: send, state: "bounced" },
	);
	assert.deepEqual(readReport(body("email.complained")), {
		kind: "post_event",
		sendId: send,
		state: "complained",
	});
	assert.equal(
		readReport(body("email.bounced", { bounce: { type: "Transient" } })).kind,
		"other",
	);
	assert.equal(
		readReport(
			JSON.stringify({
				type: "email.delivered",
				data: { tags: { kind: "post_event", send: "nope" } },
			}),
		).kind,
		"other",
	);
});
