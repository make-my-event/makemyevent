import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";

/**
 * Deleting a draft takes the guests the team added
 * (20270119090000_delete_draft_guests), and nothing else changes: a
 * published event still can't lose its guests this way, and money records
 * still stop a delete. The delete runs as the site does: app_user, signed
 * in as the owner, under policy events_delete.
 *
 * Runs only when RUN_DB_TESTS=1 (CI), against DIRECT_URL: it commits rows,
 * which stay in that throwaway database.
 */

const run = process.env.RUN_DB_TESTS === "1" && process.env.DIRECT_URL;
const skip = run ? false : "RUN_DB_TESTS=1 and DIRECT_URL are needed";

let pool: pg.Pool;
const host = randomUUID();

before(async () => {
	if (!run) return;
	pool = new pg.Pool({ connectionString: process.env.DIRECT_URL, max: 5 });
	await pool.query(
		"INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'Asha Host')",
		[host, `host-${host}@test.local`],
	);
});

after(async () => {
	await pool?.end();
});

/** A draft with a ticket and one invited guest, with an answer. */
async function draftWithGuest() {
	const id = randomUUID();
	const ticket = randomUUID();
	const guest = randomUUID();
	await pool.query(
		`INSERT INTO events (id, host_user_id, slug, title, time_zone, starts_at, ends_at)
		 VALUES ($1, $2, $3, 'Draft day', 'Asia/Kolkata',
		   now() + interval '7 days', now() + interval '7 days 3 hours')`,
		[id, host, `draft-${id}`],
	);
	await pool.query(
		"INSERT INTO ticket_types (id, event_id, name) VALUES ($1, $2, 'General')",
		[ticket, id],
	);
	await pool.query(
		`INSERT INTO registrations (id, event_id, ticket_type_id, attendee_name,
		   attendee_email, source)
		 VALUES ($1, $2, $3, 'Invited', $4, 'invite')`,
		[guest, id, ticket, `invited-${guest}@test.local`],
	);
	const { rows } = await pool.query<{ id: string }>(
		"SELECT id FROM form_fields WHERE event_id = $1 AND core = 'name'",
		[id],
	);
	await pool.query(
		`INSERT INTO registration_answers (registration_id, event_id, field_id, value)
		 VALUES ($1, $2, $3, '"Invited"')`,
		[guest, id, rows[0]?.id],
	);
	return { id, ticket, guest };
}

/** Deletes the event as its owner; how many rows went. */
async function deleteAsOwner(event: string): Promise<number> {
	const c = await pool.connect();
	try {
		await c.query("BEGIN");
		await c.query("SET LOCAL ROLE app_user");
		await c.query(
			"SELECT set_config('app.user_id', $1, true), set_config('app.aal', 'aal2', true)",
			[host],
		);
		const { rowCount } = await c.query("DELETE FROM events WHERE id = $1", [
			event,
		]);
		await c.query("COMMIT");
		return rowCount ?? 0;
	} catch (error) {
		await c.query("ROLLBACK");
		throw error;
	} finally {
		c.release();
	}
}

const count = async (table: string, event: string) =>
	Number(
		(
			await pool.query<{ n: string }>(
				`SELECT count(*) AS n FROM ${table} WHERE event_id = $1`,
				[event],
			)
		).rows[0]?.n,
	);

test("deleting a draft takes the guests the team added", { skip }, async () => {
	const e = await draftWithGuest();
	assert.equal(await deleteAsOwner(e.id), 1);
	assert.equal(await count("registrations", e.id), 0);
	assert.equal(await count("registration_answers", e.id), 0);
	const { rowCount } = await pool.query("SELECT 1 FROM events WHERE id = $1", [
		e.id,
	]);
	assert.equal(rowCount, 0);
});

test("a published event keeps its guests: deleting it is refused", {
	skip,
}, async () => {
	const e = await draftWithGuest();
	await pool.query(
		"UPDATE events SET status = 'published', venue_name = 'Hall', currency = 'INR' WHERE id = $1",
		[e.id],
	);
	// The owner may not delete it at all (events_delete).
	assert.equal(await deleteAsOwner(e.id), 0);
	// Nor can anyone else take its guests by deleting it.
	await assert.rejects(
		pool.query("DELETE FROM events WHERE id = $1", [e.id]),
		/registrations_event_id_fkey/,
	);
	assert.equal(await count("registrations", e.id), 1);
});

test("a draft with a money record still can't be deleted", {
	skip,
}, async () => {
	const e = await draftWithGuest();
	await pool.query(
		`INSERT INTO orders (event_id, ticket_type_id, purchaser_name, purchaser_email,
		   purchaser_phone, currency, fee_paid_by, price_minor, gateway_fee_minor,
		   platform_fee_minor, total_minor, organizer_share_minor, status, expires_at,
		   registration_id, paid_at, cf_payment_id)
		 VALUES ($1, $2, 'Buyer', 'buyer@test.local', '+919999999999', 'INR', 'guest',
		   10000, 0, 0, 10000, 10000, 'paid', now(), $3, now(), $4)`,
		[e.id, e.ticket, e.guest, `pay-${e.guest}`],
	);
	await assert.rejects(deleteAsOwner(e.id), /orders_/);
	assert.equal(await count("registrations", e.id), 1);
});
