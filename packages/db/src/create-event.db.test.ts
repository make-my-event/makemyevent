import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";

/**
 * Creating an event as the app does, as app_user below and at the second
 * step: the insert reads its own row back (Prisma's RETURNING), so the
 * owner must be able to see a draft they have only just made
 * (20261130090000_create_event_readback). And a draft with people in it
 * stays hidden from an owner below the second step, as before.
 *
 * Runs only when RUN_DB_TESTS=1 (CI), against DIRECT_URL.
 */

const run = process.env.RUN_DB_TESTS === "1" && process.env.DIRECT_URL;
const skip = run ? false : "RUN_DB_TESTS=1 and DIRECT_URL are needed";

let pool: pg.Pool;
const host = randomUUID();

before(async () => {
	if (!run) return;
	pool = new pg.Pool({ connectionString: process.env.DIRECT_URL, max: 4 });
	await pool.query(
		"INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'Host')",
		[host, `host-${host}@test.local`],
	);
});

after(async () => {
	await pool?.end();
});

async function asHost<T>(
	aal: "aal1" | "aal2",
	work: (c: pg.PoolClient) => Promise<T>,
): Promise<T> {
	const c = await pool.connect();
	try {
		await c.query("BEGIN");
		await c.query("SET LOCAL ROLE app_user");
		await c.query(
			"SELECT set_config('app.user_id', $1, true), set_config('app.aal', $2, true)",
			[host, aal],
		);
		const out = await work(c);
		await c.query("COMMIT");
		return out;
	} catch (error) {
		await c.query("ROLLBACK");
		throw error;
	} finally {
		c.release();
	}
}

for (const aal of ["aal1", "aal2"] as const)
	test(`an owner at ${aal} creates a draft and reads it back`, {
		skip,
	}, async () => {
		const slug = `new-${randomUUID()}`;
		const { rows } = await asHost(aal, (c) =>
			c.query<{ id: string }>(
				"INSERT INTO events (host_user_id, slug, title) VALUES ($1, $2, 'New') RETURNING id",
				[host, slug],
			),
		);
		assert.equal(rows.length, 1);
	});

test("a draft with a team is hidden below the second step", {
	skip,
}, async () => {
	const id = randomUUID();
	await pool.query(
		"INSERT INTO events (id, host_user_id, slug, title) VALUES ($1, $2, $3, 'Team')",
		[id, host, `team-${id}`],
	);
	await pool.query(
		"INSERT INTO event_members (event_id, email, display_name, role) VALUES ($1, 'helper@test.local', 'helper@test.local', 'organizer')",
		[id],
	);
	const below = await asHost("aal1", (c) =>
		c.query("SELECT id FROM events WHERE id = $1", [id]),
	);
	assert.equal(below.rows.length, 0);
	const at = await asHost("aal2", (c) =>
		c.query("SELECT id FROM events WHERE id = $1", [id]),
	);
	assert.equal(at.rows.length, 1);
});
