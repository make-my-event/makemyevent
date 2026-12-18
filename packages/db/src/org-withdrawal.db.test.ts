import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";

/**
 * Withdrawing an organization's money under concurrent presses, against a
 * real Postgres with every migration applied (CI's): however many presses
 * land at once, each ready event is withdrawn once, in one batch.
 *
 * Each press runs as the app does: its own connection and transaction, as
 * app_user, as the organization's owner at the second step. All of them
 * start their transaction and wait until every one is ready, then press at
 * once, so they really race.
 *
 * Runs only when RUN_DB_TESTS=1 (CI), against DIRECT_URL: it commits rows,
 * which stay in that throwaway database.
 */

const run = process.env.RUN_DB_TESTS === "1" && process.env.DIRECT_URL;
const skip = run ? false : "RUN_DB_TESTS=1 and DIRECT_URL are needed";
const N = 10;
const SHARES = [50_000, 30_000, 12_500];

let pool: pg.Pool;
const owner = randomUUID();

const key = () => randomBytes(18).toString("base64url");

before(async () => {
	if (!run) return;
	pool = new pg.Pool({ connectionString: process.env.DIRECT_URL, max: N + 2 });
	await pool.query(
		"INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'Owner')",
		[owner, `owner-${owner}@test.local`],
	);
});

after(async () => {
	await pool?.end();
});

/** As the owner, in a transaction of its own, at the second step. */
async function asOwner<T>(work: (c: pg.PoolClient) => Promise<T>): Promise<T> {
	const c = await pool.connect();
	try {
		await c.query("BEGIN");
		await c.query("SET LOCAL ROLE app_user");
		await c.query(
			"SELECT set_config('app.user_id', $1, true), set_config('app.aal', 'aal2', true)",
			[owner],
		);
		const result = await work(c);
		await c.query("COMMIT");
		return result;
	} catch (error) {
		await c.query("ROLLBACK");
		throw error;
	} finally {
		c.release();
	}
}

/**
 * An organization with saved details and three events over, each sold and
 * settled.
 */
async function organization(): Promise<string> {
	const org = randomUUID();
	await pool.query(
		"INSERT INTO organizations (id, owner_user_id, handle, name) VALUES ($1, $2, $3, 'Race')",
		[org, owner, `race-${org.slice(0, 8)}`],
	);
	for (const [i, share] of SHARES.entries()) {
		const event = randomUUID();
		const ticket = randomUUID();
		const registration = randomUUID();
		await pool.query(
			`INSERT INTO events (id, host_user_id, organization_id, slug, title,
			   currency, starts_at, ends_at)
			 VALUES ($1, $2, $3, $4, 'Race', 'INR', now() - interval '5 days',
			   now() - interval '4 days')`,
			[event, owner, org, `race-${event}`],
		);
		// A paid ticket asks for a phone number.
		await pool.query(
			"UPDATE form_fields SET required = true WHERE event_id = $1 AND kind = 'phone'",
			[event],
		);
		await pool.query(
			"INSERT INTO ticket_types (id, event_id, name, price_minor) VALUES ($1, $2, 'Paid', $3)",
			[ticket, event, share],
		);
		await pool.query(
			`INSERT INTO registrations (id, event_id, ticket_type_id, attendee_name,
			   attendee_email, status, source)
			 VALUES ($1, $2, $3, 'Buyer', $4, 'confirmed', 'self')`,
			[registration, event, ticket, `buyer-${registration}@test.local`],
		);
		await pool.query(
			`INSERT INTO orders (event_id, ticket_type_id, purchaser_name,
			   purchaser_email, purchaser_phone, currency, fee_paid_by, price_minor,
			   gateway_fee_minor, platform_fee_minor, total_minor,
			   organizer_share_minor, expires_at, status, registration_id, paid_at,
			   cf_payment_id, settled_at, cf_settlement_id, settled_minor,
			   cashfree_charges_minor)
			 VALUES ($1, $2, 'Buyer', $3, '+919999999999', 'INR', 'guest', $4, 0, 0,
			   $4, $4, now() - interval '6 days', 'paid', $5, now() - interval '6 days', $6,
			   now() - interval '5 days', $7, $4, 0)`,
			[
				event,
				ticket,
				`buyer-${registration}@test.local`,
				share,
				registration,
				`race-${i}-${registration}`,
				// Settled by Cashfree: only settled money can be withdrawn
				// (20261220090000_settlements).
				`settle-${i}-${registration.slice(0, 8)}`,
			],
		);
	}
	await asOwner(async (c) => {
		await c.query(
			`INSERT INTO payout_details (organization_id, method, holder_name, ifsc,
			   destination_hint, destination_secret, destination_fingerprint)
			 VALUES ($1, 'bank', 'Race', 'HDFC0001234', '••••6789', 'ciphertext', $2)`,
			[org, randomBytes(32).toString("base64url").slice(0, 43)],
		);
		await c.query(
			`INSERT INTO billing_details (organization_id, legal_name, address_line1,
			   city, state_code, postcode, pan_hint, pan_secret, billing_email)
			 VALUES ($1, 'Race', '1 Road', 'Kochi', '32', '682016', '••••234F',
			   'pan-ciphertext', 'b@test.local')`,
			[org],
		);
	});
	return org;
}

/** N presses at once, with the keys given: each batch id, or the refusal. */
async function race(org: string, keys: string[]): Promise<string[]> {
	const clients = await Promise.all(keys.map(() => pool.connect()));
	try {
		await Promise.all(
			clients.map(async (c) => {
				await c.query("BEGIN");
				await c.query("SET LOCAL ROLE app_user");
				await c.query(
					"SELECT set_config('app.user_id', $1, true), set_config('app.aal', 'aal2', true)",
					[owner],
				);
			}),
		);
		return await Promise.all(
			clients.map(async (c, i) => {
				try {
					const { rows } = await c.query<{ batch: string }>(
						"SELECT app.request_org_withdrawal($1, $2)::text AS batch",
						[org, keys[i]],
					);
					await c.query("COMMIT");
					return rows[0]?.batch ?? "none";
				} catch (error) {
					await c.query("ROLLBACK");
					const message = (error as Error).message;
					if (message.startsWith("withdraw: ")) return message;
					throw error;
				}
			}),
		);
	} finally {
		for (const c of clients) c.release();
	}
}

async function withdrawals(org: string) {
	const { rows } = await pool.query<{ batch_id: string; amount_minor: string }>(
		`SELECT w.batch_id, w.amount_minor FROM withdrawals w
		   JOIN events e ON e.id = w.event_id
		  WHERE e.organization_id = $1 AND w.status = 'requested'`,
		[org],
	);
	return rows;
}

test("presses with different keys at once withdraw each event once", {
	skip,
}, async () => {
	const org = await organization();
	const outcomes = await race(
		org,
		Array.from({ length: N }, () => key()),
	);
	const batches = outcomes.filter((o) => !o.startsWith("withdraw: "));
	assert.equal(batches.length, 1, `one press wins: ${outcomes.join(", ")}`);
	assert.ok(
		outcomes.every((o) => batches.includes(o) || o === "withdraw: open"),
		outcomes.join(", "),
	);
	const rows = await withdrawals(org);
	assert.equal(rows.length, SHARES.length);
	assert.ok(rows.every((r) => r.batch_id === batches[0]));
	assert.deepEqual(
		rows.map((r) => Number(r.amount_minor)).sort((a, b) => a - b),
		[...SHARES].sort((a, b) => a - b),
	);
});

test("the same key pressed at once is one batch", { skip }, async () => {
	const org = await organization();
	const one = key();
	const outcomes = await race(
		org,
		Array.from({ length: N }, () => one),
	);
	assert.equal(new Set(outcomes).size, 1, outcomes.join(", "));
	assert.ok(!outcomes[0]?.startsWith("withdraw: "));
	const rows = await withdrawals(org);
	assert.equal(rows.length, SHARES.length);
	const { rows: batches } = await pool.query(
		"SELECT id FROM withdrawal_batches WHERE organization_id = $1",
		[org],
	);
	assert.equal(batches.length, 1);
});
