import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { feeFor } from "../../core/src/fees.ts";

/**
 * Paid checkout (paid_checkout migration), against a real Postgres with
 * every migration applied: holds, settling a payment, the ledger and who may
 * do what.
 *
 * A checkout runs as the public page does: its own transaction, as app_user.
 * A settlement runs as the webhook does: as app_payments.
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
	pool = new pg.Pool({ connectionString: process.env.DIRECT_URL, max: 60 });
	await pool.query(
		"INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'Asha Host')",
		[host, `host-${host}@test.local`],
	);
});

after(async () => {
	await pool?.end();
});

const guest = () => `guest-${randomUUID()}@test.local`;

type Paid = {
	id: string;
	ticket: string;
	name: string;
	email: string;
	phone: string;
};

/**
 * A published event a week out with one paid ticket (₹500), its phone
 * question made required, as the editor would have it.
 */
async function paidEvent(
	o: {
		price?: number;
		capacity?: number | null;
		eventCapacity?: number | null;
		paidBy?: "guest" | "organizer";
		/** Most per booking: group booking on. */
		perBooking?: number;
	} = {},
): Promise<Paid> {
	const id = randomUUID();
	const ticket = randomUUID();
	await pool.query(
		`INSERT INTO events (id, host_user_id, slug, title, capacity, time_zone,
		   starts_at, ends_at, currency, venue_name, registration_opens_at)
		 VALUES ($1, $2, $3, 'Paid night', $4, 'Asia/Kolkata',
		   now() + interval '7 days', now() + interval '7 days 3 hours', 'INR',
		   'White Room', now() - interval '1 hour')`,
		[id, host, `paid-${id}`, o.eventCapacity ?? null],
	);
	const c = await pool.connect();
	try {
		await c.query("BEGIN");
		await c.query(
			"UPDATE form_fields SET required = true WHERE event_id = $1 AND kind = 'phone'",
			[id],
		);
		await c.query(
			`INSERT INTO ticket_types (id, event_id, name, price_minor, capacity,
			   fee_paid_by, max_per_person, booking)
			 VALUES ($1, $2, 'General', $3, $4, $5, $6,
			   CASE WHEN $6::int IS NULL THEN 'one' ELSE 'group' END)`,
			[
				ticket,
				id,
				o.price ?? 50_000,
				o.capacity ?? null,
				o.paidBy ?? "guest",
				o.perBooking ?? null,
			],
		);
		await c.query("UPDATE events SET status = 'published' WHERE id = $1", [id]);
		await c.query("COMMIT");
	} catch (error) {
		await c.query("ROLLBACK");
		throw error;
	} finally {
		c.release();
	}
	const { rows } = await pool.query<{
		id: string;
		core: string | null;
		kind: string;
	}>(
		"SELECT id, core, kind FROM form_fields WHERE event_id = $1 AND archived_at IS NULL",
		[id],
	);
	const find = (
		pick: (r: { core: string | null; kind: string }) => boolean,
	) => {
		const row = rows.find(pick);
		assert.ok(row);
		return row.id;
	};
	return {
		id,
		ticket,
		name: find((r) => r.core === "name"),
		email: find((r) => r.core === "email"),
		phone: find((r) => r.kind === "phone"),
	};
}

const answers = (e: Paid, email: string, phone = "+919876543210") => [
	{ field_id: e.name, value: "Ananya", other_text: null },
	{ field_id: e.email, value: email, other_text: null },
	{ field_id: e.phone, value: phone, other_text: null },
];

type Checkout = {
	order_id: string | null;
	outcome: string;
	total_minor: string | null;
	purchaser_phone: string | null;
	registration_id: string | null;
};

async function checkout(
	e: Paid,
	email: string,
	o: { answers?: unknown[]; userId?: string; quantity?: number } = {},
): Promise<Checkout> {
	const c = await pool.connect();
	try {
		await c.query("BEGIN");
		await c.query("SET LOCAL ROLE app_user");
		if (o.userId)
			await c.query(
				"SELECT set_config('app.user_id', $1, true), set_config('app.aal', 'aal1', true)",
				[o.userId],
			);
		const { rows } = await c.query<Checkout>(
			"SELECT * FROM app.begin_checkout($1, $2, 'Ananya', $3, $4::jsonb, $5, NULL)",
			[
				e.id,
				e.ticket,
				email,
				JSON.stringify(o.answers ?? answers(e, email)),
				o.quantity ?? 1,
			],
		);
		await c.query("COMMIT");
		assert.ok(rows[0]);
		return rows[0];
	} catch (error) {
		await c.query("ROLLBACK");
		throw error;
	} finally {
		c.release();
	}
}

/** The refusal's message, or "ok". */
async function outcome(work: Promise<unknown>): Promise<string> {
	try {
		await work;
		return "ok";
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	}
}

type Settled = { outcome: string; registration_id: string | null };

async function settle(
	order: string,
	amount: bigint | string,
	paymentId = `cf-${randomUUID().slice(0, 12)}`,
	currency = "INR",
): Promise<Settled> {
	const c = await pool.connect();
	try {
		await c.query("BEGIN");
		await c.query("SET LOCAL ROLE app_payments");
		const id = createHash("sha256").update(randomUUID()).digest("hex");
		await c.query(
			"SELECT app.record_payment_event($1, 'PAYMENT_SUCCESS_WEBHOOK', $2, '{}'::jsonb)",
			[id, order],
		);
		const { rows } = await c.query<Settled>(
			"SELECT * FROM app.settle_payment($1, $2, $3, $4)",
			[order, paymentId, amount.toString(), currency],
		);
		await c.query("COMMIT");
		assert.ok(rows[0]);
		return rows[0];
	} catch (error) {
		await c.query("ROLLBACK");
		throw error;
	} finally {
		c.release();
	}
}

test("the database's fee is the one packages/core shows", {
	skip,
}, async () => {
	const prices: bigint[] = [];
	for (let p = 1_000n; p <= 100_000_000n; p = p * 3n + 7n) prices.push(p);
	prices.push(1_000n, 1_001n, 9_999n, 50_000n, 100_000_000n);
	const { rows } = await pool.query<{
		price: string;
		gateway: string;
		platform: string;
	}>(
		"SELECT p::text AS price, f.gateway::text, f.platform::text FROM unnest($1::bigint[]) p, app.paid_fee(p) f",
		[prices.map(String)],
	);
	for (const row of rows) {
		const core = feeFor(BigInt(row.price), "guest");
		assert.equal(BigInt(row.gateway), core.gateway, `gateway on ${row.price}`);
		assert.equal(
			BigInt(row.platform),
			core.platform,
			`platform on ${row.price}`,
		);
	}
});

test("a paid ticket needs a required phone question everyone sees", {
	skip,
}, async () => {
	const e = await paidEvent();
	// Making it optional, hiding it behind a condition, or removing it, is
	// refused at commit while the ticket is paid.
	for (const change of [
		"UPDATE form_fields SET required = false WHERE id = $1",
		`UPDATE form_fields SET show_if = '{"all":[]}'::jsonb WHERE id = $1`,
		"UPDATE form_fields SET archived_at = now(), position = NULL WHERE id = $1",
		"DELETE FROM form_fields WHERE id = $1",
	]) {
		assert.match(
			await outcome(pool.query(change, [e.phone])),
			/paid ticket needs a phone question/,
			change,
		);
	}
	// A free event may do any of it, and making a ticket paid without the
	// question is refused.
	const c = await pool.connect();
	try {
		await c.query("BEGIN");
		await c.query("UPDATE ticket_types SET price_minor = 0 WHERE id = $1", [
			e.ticket,
		]);
		await c.query("UPDATE form_fields SET required = false WHERE id = $1", [
			e.phone,
		]);
		await c.query("COMMIT");
	} finally {
		c.release();
	}
	assert.match(
		await outcome(
			pool.query("UPDATE ticket_types SET price_minor = 50000 WHERE id = $1", [
				e.ticket,
			]),
		),
		/paid ticket needs a phone question/,
	);
});

test("a paid price is ₹10 or more", { skip }, async () => {
	const e = await paidEvent();
	assert.match(
		await outcome(
			pool.query("UPDATE ticket_types SET price_minor = 999 WHERE id = $1", [
				e.ticket,
			]),
		),
		/ticket_types_paid_price/,
	);
});

test("checkout works the amounts out from the ticket", { skip }, async () => {
	const e = await paidEvent({ price: 50_000 });
	const email = guest();
	const r = await checkout(e, email);
	assert.equal(r.outcome, "created");
	assert.equal(r.total_minor, "51800");
	assert.equal(r.purchaser_phone, "+919876543210");

	const absorbed = await paidEvent({ price: 50_000, paidBy: "organizer" });
	const { rows } = await pool.query(
		"SELECT total_minor::text, organizer_share_minor::text FROM orders WHERE id = $1",
		[(await checkout(absorbed, guest())).order_id],
	);
	assert.deepEqual(rows[0], {
		total_minor: "50000",
		organizer_share_minor: "48200",
	});
});

test("a second checkout for the same email resumes the first", {
	skip,
}, async () => {
	const e = await paidEvent();
	const email = guest();
	const first = await checkout(e, email);
	const again = await checkout(e, email);
	assert.equal(again.outcome, "resumed");
	assert.equal(again.order_id, first.order_id);
});

test("an order from before a price change is made again, not resumed", {
	skip,
}, async () => {
	const e = await paidEvent({ price: 50_000 });
	const email = guest();
	const first = await checkout(e, email);
	assert.equal(first.total_minor, "51800");
	await pool.query(
		"UPDATE ticket_types SET price_minor = 60000 WHERE id = $1",
		[e.ticket],
	);
	const again = await checkout(e, email);
	assert.equal(again.outcome, "created");
	assert.notEqual(again.order_id, first.order_id);
	assert.equal(
		again.total_minor,
		String(60_000n + feeFor(60_000n, "guest").fee),
	);
	const { rows } = await pool.query("SELECT status FROM orders WHERE id = $1", [
		first.order_id,
	]);
	assert.equal(rows[0].status, "expired");
});

test("checkout refuses a free ticket, and a missing phone answer", {
	skip,
}, async () => {
	const e = await paidEvent();
	const email = guest();
	assert.match(
		await outcome(
			checkout(e, email, { answers: answers(e, email).slice(0, 2) }),
		),
		/registration: no phone/,
	);
	await pool.query("UPDATE ticket_types SET price_minor = 0 WHERE id = $1", [
		e.ticket,
	]);
	assert.match(await outcome(checkout(e, guest())), /registration: not paid/);
});

test("fifty buyers at once for ten places: ten holds", { skip }, async () => {
	const e = await paidEvent({ capacity: 10 });
	const results = await Promise.all(
		Array.from({ length: 50 }, () => outcome(checkout(e, guest()))),
	);
	assert.equal(results.filter((r) => r === "ok").length, 10);
	assert.equal(results.filter((r) => r === "ticket full").length, 40);
	const { rows } = await pool.query(
		"SELECT count(*)::int AS n FROM orders WHERE ticket_type_id = $1 AND status = 'pending'",
		[e.ticket],
	);
	assert.equal(rows[0].n, 10);
});

test("a hold keeps the place from a free registration, until it runs out", {
	skip,
}, async () => {
	// One place in the whole event; a paid and a free ticket share it.
	const e = await paidEvent({ eventCapacity: 1 });
	const free = randomUUID();
	await pool.query(
		"INSERT INTO ticket_types (id, event_id, name, price_minor) VALUES ($1, $2, 'Free', 0)",
		[free, e.id],
	);
	const order = (await checkout(e, guest())).order_id;
	const register = (email: string) =>
		pool.query(
			"INSERT INTO registrations (event_id, ticket_type_id, attendee_name, attendee_email, source) VALUES ($1, $2, 'Ravi', $3, 'self')",
			[e.id, free, email],
		);
	assert.equal(await outcome(register(guest())), "event full");
	await pool.query(
		"UPDATE orders SET expires_at = now() - interval '1 second' WHERE id = $1",
		[order],
	);
	assert.equal(await outcome(register(guest())), "ok");
});

test("settling: one place, one balanced ledger, however often", {
	skip,
}, async () => {
	const e = await paidEvent();
	const email = guest();
	const order = (await checkout(e, email)).order_id;
	assert.ok(order);
	const first = await settle(order, 51_800n, "cf-pay-1");
	assert.equal(first.outcome, "paid");
	const second = await settle(order, 51_800n, "cf-pay-1");
	assert.equal(second.outcome, "already");
	assert.equal(second.registration_id, first.registration_id);

	const regs = await pool.query(
		"SELECT status, source FROM registrations WHERE event_id = $1 AND attendee_email = $2",
		[e.id, email],
	);
	assert.deepEqual(regs.rows, [{ status: "confirmed", source: "paid" }]);
	const answers = await pool.query(
		"SELECT count(*)::int AS n FROM registration_answers WHERE registration_id = $1",
		[first.registration_id],
	);
	assert.equal(answers.rows[0].n, 3);
	const ledger = await pool.query(
		"SELECT count(*)::int AS n, sum(amount_minor)::text AS total FROM ledger_entries WHERE order_id = $1",
		[order],
	);
	assert.deepEqual(ledger.rows[0], { n: 4, total: "0" });
	const audit = await pool.query(
		"SELECT action FROM audit_log WHERE target_id = $1",
		[order],
	);
	assert.deepEqual(audit.rows, [{ action: "order.paid" }]);
});

test("a group: the amounts times the quantity, ₹3 a ticket", {
	skip,
}, async () => {
	const e = await paidEvent({ price: 50_000, perBooking: 4 });
	const r = await checkout(e, guest(), { quantity: 3 });
	assert.equal(r.outcome, "created");
	// 3 × (₹500 + ₹18 fee).
	assert.equal(r.total_minor, "155400");
	const { rows } = await pool.query(
		`SELECT quantity, price_minor::text, gateway_fee_minor::text,
		   platform_fee_minor::text, organizer_share_minor::text
		   FROM orders WHERE id = $1`,
		[r.order_id],
	);
	assert.deepEqual(rows[0], {
		quantity: 3,
		price_minor: "50000",
		gateway_fee_minor: "3540",
		platform_fee_minor: "1860",
		organizer_share_minor: "150000",
	});
	assert.equal(
		await outcome(checkout(e, guest(), { quantity: 5 })),
		"registration: too many",
	);
	const single = await paidEvent();
	assert.equal(
		await outcome(checkout(single, guest(), { quantity: 2 })),
		"registration: too many",
	);
});

test("a group's hold takes all its places; another number starts afresh", {
	skip,
}, async () => {
	const e = await paidEvent({ capacity: 5, perBooking: 5 });
	const email = guest();
	const first = await checkout(e, email, { quantity: 4 });
	assert.equal(
		await outcome(checkout(e, guest(), { quantity: 2 })),
		"registration: only 1 left",
	);
	const same = await checkout(e, email, { quantity: 4 });
	assert.equal(same.outcome, "resumed");
	assert.equal(same.order_id, first.order_id);
	const fewer = await checkout(e, email, { quantity: 2 });
	assert.equal(fewer.outcome, "created");
	assert.notEqual(fewer.order_id, first.order_id);
	const { rows } = await pool.query("SELECT status FROM orders WHERE id = $1", [
		first.order_id,
	]);
	assert.equal(rows[0].status, "expired");
	assert.equal(await outcome(checkout(e, guest(), { quantity: 3 })), "ok");
});

test("settling a group: every place, one booking, answers once", {
	skip,
}, async () => {
	const e = await paidEvent({ perBooking: 4 });
	const email = guest();
	const order = (await checkout(e, email, { quantity: 3 })).order_id;
	assert.ok(order);
	const settleAll = async () => {
		const c = await pool.connect();
		try {
			await c.query("BEGIN");
			await c.query("SET LOCAL ROLE app_payments");
			const { rows } = await c.query<{
				outcome: string;
				registration_id: string;
			}>("SELECT * FROM app.settle_payment($1, 'cf-group-1', 155400, 'INR')", [
				order,
			]);
			await c.query("COMMIT");
			return rows;
		} finally {
			c.release();
		}
	};
	const paid = await settleAll();
	assert.equal(paid.length, 3);
	assert.ok(paid.every((r) => r.outcome === "paid"));
	const again = await settleAll();
	assert.deepEqual(
		again.map((r) => [r.outcome, r.registration_id]),
		paid.map((r) => ["already", r.registration_id]),
	);
	const { rows } = await pool.query(
		`SELECT r.booking_id = $2 AS ours, r.booking_seat,
		   (SELECT count(*)::int FROM registration_answers a
		     WHERE a.registration_id = r.id) AS answers
		   FROM registrations r WHERE r.event_id = $1 ORDER BY r.booking_seat`,
		[e.id, order],
	);
	assert.deepEqual(rows, [
		{ ours: true, booking_seat: 1, answers: 3 },
		{ ours: true, booking_seat: 2, answers: 0 },
		{ ours: true, booking_seat: 3, answers: 0 },
	]);
	const ledger = await pool.query(
		"SELECT count(*)::int AS n, sum(amount_minor)::text AS total FROM ledger_entries WHERE order_id = $1",
		[order],
	);
	assert.deepEqual(ledger.rows[0], { n: 4, total: "0" });
});

test("twenty groups of three at once for ten places: three holds", {
	skip,
}, async () => {
	const e = await paidEvent({ capacity: 10, perBooking: 3 });
	const results = await Promise.all(
		Array.from({ length: 20 }, () =>
			outcome(checkout(e, guest(), { quantity: 3 })),
		),
	);
	assert.equal(results.filter((r) => r === "ok").length, 3);
	const { rows } = await pool.query(
		"SELECT coalesce(sum(quantity), 0)::int AS n FROM orders WHERE ticket_type_id = $1 AND status = 'pending'",
		[e.ticket],
	);
	assert.equal(rows[0].n, 9);
});

test("a payment for any other amount or currency is refused", {
	skip,
}, async () => {
	const e = await paidEvent();
	const order = (await checkout(e, guest())).order_id;
	assert.ok(order);
	assert.match(await outcome(settle(order, 51_999n)), /amount mismatch/);
	assert.match(
		await outcome(settle(order, 51_800n, undefined, "USD")),
		/amount mismatch/,
	);
	const { rows } = await pool.query("SELECT status FROM orders WHERE id = $1", [
		order,
	]);
	assert.equal(rows[0].status, "pending");
});

test("paid after the hold ran out and the place went: paid_no_place", {
	skip,
}, async () => {
	const e = await paidEvent({ capacity: 1 });
	const late = (await checkout(e, guest())).order_id;
	assert.ok(late);
	await pool.query(
		"UPDATE orders SET expires_at = now() - interval '1 second' WHERE id = $1",
		[late],
	);
	const taken = (await checkout(e, guest())).order_id;
	assert.ok(taken);
	assert.equal((await settle(taken, 51_800n)).outcome, "paid");
	const r = await settle(late, 51_800n);
	assert.equal(r.outcome, "no_place");
	const { rows } = await pool.query(
		"SELECT o.status, (SELECT count(*)::int FROM ledger_entries l WHERE l.order_id = o.id) AS rows FROM orders o WHERE o.id = $1",
		[late],
	);
	assert.deepEqual(rows[0], { status: "paid_no_place", rows: 4 });
});

test("only app_payments confirms a payment", { skip }, async () => {
	const e = await paidEvent();
	const order = (await checkout(e, guest())).order_id;
	for (const attempt of [
		"SELECT * FROM app.settle_payment($1, 'cf-x', 51800, 'INR')",
		"SELECT app.record_payment_event(repeat('a', 64), 'x', $1, '{}')",
		"SELECT app.note_failed_attempt($1, 'FAILED')",
		"UPDATE orders SET status = 'paid' WHERE id = $1",
		"SELECT 1 FROM ledger_entries WHERE order_id = $1",
		"SELECT 1 FROM payment_events WHERE order_id = $1",
	]) {
		const c = await pool.connect();
		try {
			await c.query("BEGIN");
			await c.query("SET LOCAL ROLE app_user");
			assert.match(
				await outcome(c.query(attempt, [order])),
				/permission denied/,
				attempt,
			);
		} finally {
			await c.query("ROLLBACK");
			c.release();
		}
	}
	// And app_payments can do nothing else.
	const c = await pool.connect();
	try {
		await c.query("BEGIN");
		await c.query("SET LOCAL ROLE app_payments");
		assert.match(
			await outcome(c.query("SELECT 1 FROM orders")),
			/permission denied/,
		);
	} finally {
		await c.query("ROLLBACK");
		c.release();
	}
});

test("the ledger is never changed or removed, even by its owner", {
	skip,
}, async () => {
	const e = await paidEvent();
	const order = (await checkout(e, guest())).order_id;
	assert.ok(order);
	await settle(order, 51_800n);
	for (const change of [
		"UPDATE ledger_entries SET amount_minor = 0 WHERE order_id = $1",
		"DELETE FROM ledger_entries WHERE order_id = $1",
	])
		assert.match(
			await outcome(pool.query(change, [order])),
			/never changed or removed/,
		);
});

test("orders: the buyer's account and the event's managers read them", {
	skip,
}, async () => {
	const buyer = randomUUID();
	const email = `buyer-${buyer}@test.local`;
	await pool.query(
		"INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'Bea')",
		[buyer, email],
	);
	const e = await paidEvent();
	const order = (await checkout(e, email, { userId: buyer })).order_id;
	const sees = async (userId: string, aal: string) => {
		const c = await pool.connect();
		try {
			await c.query("BEGIN");
			await c.query("SET LOCAL ROLE app_user");
			await c.query(
				"SELECT set_config('app.user_id', $1, true), set_config('app.aal', $2, true)",
				[userId, aal],
			);
			const { rows } = await c.query("SELECT id FROM orders WHERE id = $1", [
				order,
			]);
			return rows.length === 1;
		} finally {
			await c.query("ROLLBACK");
			c.release();
		}
	};
	assert.equal(await sees(buyer, "aal1"), true);
	assert.equal(await sees(host, "aal2"), true);
	assert.equal(await sees(randomUUID(), "aal1"), false);
	assert.equal(await sees("", ""), false);
});

test("someone else typing your email can't open your payment", {
	skip,
}, async () => {
	const e = await paidEvent();
	const email = guest();
	await checkout(e, email);
	assert.match(
		await outcome(
			checkout(e, email, { answers: answers(e, email, "+919999999999") }),
		),
		/registration: in progress/,
	);
});

test("a question deleted while paying doesn't cost the place", {
	skip,
}, async () => {
	const e = await paidEvent();
	const extra = randomUUID();
	await pool.query(
		`INSERT INTO form_fields (id, event_id, kind, label, position)
		 VALUES ($1, $2, 'short_text', 'Company', 50)`,
		[extra, e.id],
	);
	const email = guest();
	const order = (
		await checkout(e, email, {
			answers: [
				...answers(e, email),
				{ field_id: extra, value: "Acme", other_text: null },
			],
		})
	).order_id;
	assert.ok(order);
	await pool.query("DELETE FROM form_fields WHERE id = $1", [extra]);
	const r = await settle(order, 51_800n);
	assert.equal(r.outcome, "paid");
});
