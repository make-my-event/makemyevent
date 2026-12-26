import assert from "node:assert/strict";
import { test } from "node:test";
import { personOf } from "./session-claims.ts";

const id = "aaaaaaaa-0000-4000-8000-000000000001";
const session = "eeeeeeee-0000-4000-8000-000000000001";
const good = {
	sub: id,
	session_id: session,
	role: "authenticated",
	email: "asha@test.local",
	user_metadata: { full_name: "Asha" },
};

test("a signed-in person's token names them and its session", () => {
	assert.deepEqual(personOf(good), {
		id,
		sessionId: session,
		email: "asha@test.local",
		user_metadata: { full_name: "Asha" },
	});
});

test("a token that is not a person's names no one", () => {
	assert.equal(personOf({ ...good, role: "anon" }), null);
	assert.equal(personOf({ ...good, role: "service_role" }), null);
	assert.equal(personOf({ ...good, role: undefined }), null);
});

test("without a person or a session, no one", () => {
	assert.equal(personOf({ ...good, sub: undefined }), null);
	assert.equal(personOf({ ...good, sub: "not-an-id" }), null);
	assert.equal(personOf({ ...good, session_id: undefined }), null);
	assert.equal(personOf({ ...good, session_id: "x' OR 1=1" }), null);
	assert.equal(personOf({}), null);
});

test("odd extras are left out, not trusted", () => {
	const p = personOf({ ...good, email: 42, user_metadata: "x" });
	assert.equal(p?.email, undefined);
	assert.deepEqual(p?.user_metadata, {});
});
