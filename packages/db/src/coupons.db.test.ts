import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { couponPrice } from "../../core/src/coupons.ts";
import { feeFor } from "../../core/src/fees.ts";

/**
 * Coupons (coupons migration), against a real Postgres with every migration
 * applied: the discount at checkout, the most places a code may take under
 * load, a code that takes the whole price, the ₹10 floor, and who may read
 * and change codes.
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
	pool = new pg.Pool({ connectionString: process.env.DIRECT_URL, max: 40 });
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
	other: string;
	name: string;
	email: string;
	phone: string;
};

/** A published event a week out with two paid tickets, General and Other. */
async function paidEvent(
	o: {
		price?: number;
		perBooking?: number;
		paidBy?: "guest" | "organizer";
	} = {},
): Promise<Paid> {
	const id = randomUUID();
	const ticket = randomUUID();
	const other = randomUUID();
	await pool.query(
		`INSERT INTO events (id, host_user_id, slug, title, time_zone,
		   starts_at, ends_at, currency, venue_name, registration_opens_at)
		 VALUES ($1, $2, $3, 'Coupon night', 'Asia/Kolkata',
		   now() + interval '7 days', now() + interval '7 days 3 hours', 'INR',
		   'White Room', now() - interval '1 hour')`,
		[id, host, `coupon-${id}`],
	);
	const c = await pool.connect();
	try {
		await c.query("BEGIN");
		await c.query(
			"UPDATE form_fields SET required = true WHERE event_id = $1 AND kind = 'phone'",
			[id],
		);
		await c.query(
			`INSERT INTO ticket_types (id, event_id, name, price_minor, fee_paid_by,
			   max_per_person, booking, position)
			 VALUES ($1, $3, 'General', $4, $5, $6,
			          CASE WHEN $6::int IS NULL THEN 'one' ELSE 'group' END, 0),
			        ($2, $3, 'Other', 80000, 'guest', NULL, 'one', 1)`,
			[
				ticket,
				other,
				id,
				o.price ?? 50_000,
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
		other,
		name: find((r) => r.core === "name"),
		email: find((r) => r.core === "email"),
		phone: find((r) => r.kind === "phone"),
	};
}

/** A code, made as the host does it from the dashboard. */
async function coupon(
	e: Paid,
	o: {
		code?: string;
		kind?: "percent" | "amount";
		value?: number;
		maxUses?: number | null;
		tickets?: string[];
		active?: boolean;
		startsAt?: string;
		endsAt?: string;
	} = {},
): Promise<{ id: string; code: string }> {
	const code = o.code ?? `C${randomUUID().slice(0, 8).toUpperCase()}`;
	const { rows } = await pool.query<{ id: string }>(
		`INSERT INTO coupons (event_id, code, kind, value, max_uses, all_tickets,
		   active, starts_at, ends_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
		[
			e.id,
			code,
			o.kind ?? "percent",
			o.value ?? 20,
			o.maxUses ?? null,
			!o.tickets,
			o.active ?? true,
			o.startsAt ?? null,
			o.endsAt ?? null,
		],
	);
	const id = rows[0]?.id;
	assert.ok(id);
	for (const t of o.tickets ?? [])
		await pool.query(
			"INSERT INTO coupon_tickets (coupon_id, event_id, ticket_type_id) VALUES ($1, $2, $3)",
			[id, e.id, t],
		);
	return { id, code };
}

const answers = (e: Paid, email: string) => [
	{ field_id: e.name, value: "Ananya", other_text: null },
	{ field_id: e.email, value: email, other_text: null },
	{ field_id: e.phone, value: "+919876543210", other_text: null },
];

type Checkout = {
	order_id: string | null;
	outcome: string;
	total_minor: string | null;
	registration_id: string | null;
	ticket_code: string | null;
};

async function checkout(
	e: Paid,
	email: string,
	code: string | null,
	o: { quantity?: number; ticket?: string } = {},
): Promise<Checkout[]> {
	const c = await pool.connect();
	try {
		await c.query("BEGIN");
		await c.query("SET LOCAL ROLE app_user");
		const { rows } = await c.query<Checkout>(
			"SELECT * FROM app.begin_checkout($1, $2, 'Ananya', $3, $4::jsonb, $5, NULL, NULL, $6)",
			[
				e.id,
				o.ticket ?? e.ticket,
				email,
				JSON.stringify(answers(e, email)),
				o.quantity ?? 1,
				code,
			],
		);
		await c.query("COMMIT");
		return rows;
	} catch (error) {
		await c.query("ROLLBACK");
		throw error;
	} finally {
		c.release();
	}
}

async function outcome(work: Promise<unknown>): Promise<string> {
	try {
		await work;
		return "ok";
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	}
}

async function order(id: string) {
	const { rows } = await pool.query<{
		price_minor: string;
		list_price_minor: string | null;
		coupon_code: string | null;
		total_minor: string;
		gateway_fee_minor: string;
		platform_fee_minor: string;
		organizer_share_minor: string;
		status: string;
		cf_payment_id: string | null;
	}>("SELECT * FROM orders WHERE id = $1", [id]);
	assert.ok(rows[0]);
	return rows[0];
}

test("the database's coupon price is the one packages/core shows", {
	skip,
}, async () => {
	const cases: [bigint, "percent" | "amount", bigint][] = [];
	for (const price of [
		1_000n,
		1_001n,
		1_500n,
		2_000n,
		33_333n,
		50_000n,
		99_999n,
		100_000_000n,
	])
		for (const pct of [1n, 10n, 33n, 50n, 90n, 99n, 100n])
			cases.push([price, "percent", pct]);
	for (const price of [1_000n, 1_500n, 50_000n])
		for (const amt of [
			1n,
			500n,
			999n,
			1_000n,
			1_499n,
			1_500n,
			49_000n,
			50_000n,
			90_000n,
		])
			cases.push([price, "amount", amt]);
	const { rows } = await pool.query<{ i: number; p: string }>(
		`SELECT i, app.coupon_price(c.price, c.kind, c.value)::text AS p
		   FROM unnest($1::bigint[], $2::text[], $3::bigint[]) WITH ORDINALITY
		     AS c(price, kind, value, i)`,
		[
			cases.map((c) => c[0].toString()),
			cases.map((c) => c[1]),
			cases.map((c) => c[2].toString()),
		],
	);
	for (const row of rows) {
		const [price, kind, value] = cases[row.i - 1] as (typeof cases)[number];
		assert.equal(
			BigInt(row.p),
			couponPrice(price, kind, value),
			`${kind} ${value} on ${price}`,
		);
	}
});

test("a code takes its discount off the price, and the fee is on what's left", {
	skip,
}, async () => {
	const e = await paidEvent();
	const c = await coupon(e, { value: 20 });
	const [row] = await checkout(e, guest(), c.code.toLowerCase(), {
		quantity: 1,
	});
	assert.equal(row?.outcome, "created");
	const o = await order(row?.order_id ?? "");
	const fee = feeFor(40_000n, "guest");
	assert.equal(o.price_minor, "40000");
	assert.equal(o.list_price_minor, "50000");
	assert.equal(o.coupon_code, c.code);
	assert.equal(BigInt(o.total_minor), fee.total);
	assert.equal(BigInt(o.organizer_share_minor), 40_000n);
});

test("the organizer paying the fee: it comes out of the discounted share", {
	skip,
}, async () => {
	const e = await paidEvent({ paidBy: "organizer" });
	const c = await coupon(e, { kind: "amount", value: 10_000 });
	const [row] = await checkout(e, guest(), c.code);
	const o = await order(row?.order_id ?? "");
	const fee = feeFor(40_000n, "organizer");
	assert.equal(o.total_minor, "40000");
	assert.equal(BigInt(o.organizer_share_minor), fee.organizerShare);
});

test("a code takes no more places than its limit, however many arrive at once", {
	skip,
}, async () => {
	const e = await paidEvent();
	const c = await coupon(e, { maxUses: 5 });
	const results = await Promise.all(
		Array.from({ length: 20 }, () => outcome(checkout(e, guest(), c.code))),
	);
	assert.equal(results.filter((r) => r === "ok").length, 5);
	assert.ok(
		results.filter((r) => r !== "ok").every((r) => /coupon: used up/.test(r)),
	);
	const { rows } = await pool.query<{ uses: string }>(
		"SELECT app.coupon_uses($1)::text AS uses",
		[c.id],
	);
	assert.equal(rows[0]?.uses, "5");
});

test("a group counts each place, and is told how many are left", {
	skip,
}, async () => {
	const e = await paidEvent({ perBooking: 10 });
	const c = await coupon(e, { maxUses: 3 });
	assert.equal(
		await outcome(checkout(e, guest(), c.code, { quantity: 2 })),
		"ok",
	);
	assert.match(
		await outcome(checkout(e, guest(), c.code, { quantity: 2 })),
		/coupon: only 1 left/,
	);
});

test("an unpaid hold that ends gives its places back", { skip }, async () => {
	const e = await paidEvent();
	const c = await coupon(e, { maxUses: 1 });
	const [first] = await checkout(e, guest(), c.code);
	assert.match(await outcome(checkout(e, guest(), c.code)), /coupon: used up/);
	await pool.query(
		"UPDATE orders SET expires_at = now() - interval '1 second' WHERE id = $1",
		[first?.order_id],
	);
	assert.equal(await outcome(checkout(e, guest(), c.code)), "ok");
});

test("the guest's own live order is resumed, even on the code's last place", {
	skip,
}, async () => {
	const e = await paidEvent();
	const c = await coupon(e, { maxUses: 1 });
	const email = guest();
	const [first] = await checkout(e, email, c.code);
	const [again] = await checkout(e, email, c.code);
	assert.equal(again?.outcome, "resumed");
	assert.equal(again?.order_id, first?.order_id);
	// Without the code it's a different price: a new order.
	const [plain] = await checkout(e, email, null);
	assert.equal(plain?.outcome, "created");
	assert.equal((await order(plain?.order_id ?? "")).price_minor, "50000");
});

test("a code that is off, early, ended or for another ticket is refused", {
	skip,
}, async () => {
	const e = await paidEvent();
	const off = await coupon(e, { active: false });
	const early = await coupon(e, {
		startsAt: new Date(Date.now() + 86_400_000).toISOString(),
	});
	const ended = await coupon(e, {
		startsAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
		endsAt: new Date(Date.now() - 86_400_000).toISOString(),
	});
	const other = await coupon(e, { tickets: [e.other] });
	assert.match(
		await outcome(checkout(e, guest(), off.code)),
		/coupon: invalid/,
	);
	assert.match(
		await outcome(checkout(e, guest(), "NOPE123")),
		/coupon: invalid/,
	);
	assert.match(
		await outcome(checkout(e, guest(), early.code)),
		/coupon: not yet/,
	);
	assert.match(
		await outcome(checkout(e, guest(), ended.code)),
		/coupon: ended/,
	);
	assert.match(
		await outcome(checkout(e, guest(), other.code)),
		/coupon: other ticket/,
	);
	assert.equal(
		await outcome(checkout(e, guest(), other.code, { ticket: e.other })),
		"ok",
	);
});

test("a price left under ₹10 is charged ₹10", { skip }, async () => {
	const e = await paidEvent({ price: 1_500 });
	const c = await coupon(e, { kind: "amount", value: 1_000 });
	const [row] = await checkout(e, guest(), c.code);
	assert.equal((await order(row?.order_id ?? "")).price_minor, "1000");
});

test("a code that takes the whole price confirms the places with no payment", {
	skip,
}, async () => {
	const e = await paidEvent({ perBooking: 5 });
	const c = await coupon(e, { value: 100, maxUses: 10 });
	const rows = await checkout(e, guest(), c.code, { quantity: 2 });
	assert.equal(rows.length, 2);
	assert.ok(
		rows.every(
			(r) => r.outcome === "free" && r.registration_id && r.ticket_code,
		),
	);
	const o = await order(rows[0]?.order_id ?? "");
	assert.equal(o.status, "paid");
	assert.equal(o.total_minor, "0");
	assert.equal(o.cf_payment_id, null);
	const { rows: regs } = await pool.query<{ status: string }>(
		"SELECT status FROM registrations WHERE booking_id = $1",
		[rows[0]?.order_id],
	);
	assert.deepEqual(
		regs.map((r) => r.status),
		["confirmed", "confirmed"],
	);
	const { rows: ledger } = await pool.query(
		"SELECT 1 FROM ledger_entries WHERE order_id = $1",
		[rows[0]?.order_id],
	);
	assert.equal(ledger.length, 0);
	const { rows: uses } = await pool.query<{ uses: string }>(
		"SELECT app.coupon_uses($1)::text AS uses",
		[c.id],
	);
	assert.equal(uses[0]?.uses, "2");
	// Nothing to settle or refund.
	const { rows: unsettled } = await pool.query(
		"SELECT 1 FROM app.unsettled_orders(500, interval '0') u WHERE u.order_id = $1",
		[rows[0]?.order_id],
	);
	assert.equal(unsettled.length, 0);
});

test("a used code keeps its name and can't be deleted", { skip }, async () => {
	const e = await paidEvent();
	const c = await coupon(e);
	await checkout(e, guest(), c.code);
	assert.match(
		await outcome(
			pool.query("UPDATE coupons SET code = 'RENAMED' WHERE id = $1", [c.id]),
		),
		/coupon: used/,
	);
	assert.match(
		await outcome(pool.query("DELETE FROM coupons WHERE id = $1", [c.id])),
		/foreign key/,
	);
	assert.equal(
		await outcome(
			pool.query("UPDATE coupons SET active = false WHERE id = $1", [c.id]),
		),
		"ok",
	);
});

test("only the event's team reads codes; anyone can preview one", {
	skip,
}, async () => {
	const e = await paidEvent();
	const c = await coupon(e, { value: 50, maxUses: 4 });
	const stranger = randomUUID();
	await pool.query(
		"INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'Stranger')",
		[stranger, `s-${stranger}@test.local`],
	);
	const cx = await pool.connect();
	try {
		await cx.query("BEGIN");
		await cx.query("SET LOCAL ROLE app_user");
		await cx.query(
			"SELECT set_config('app.user_id', $1, true), set_config('app.aal', 'aal2', true)",
			[stranger],
		);
		const seen = await cx.query("SELECT 1 FROM coupons WHERE event_id = $1", [
			e.id,
		]);
		assert.equal(seen.rowCount, 0);
		const changed = await cx.query(
			"UPDATE coupons SET value = 90 WHERE id = $1",
			[c.id],
		);
		assert.equal(changed.rowCount, 0);
		const preview = await cx.query<{
			ticket_id: string;
			price_minor: string;
			uses_left: string;
		}>(
			"SELECT ticket_id::text, price_minor::text, uses_left::text FROM app.coupon_preview($1, $2) ORDER BY price_minor",
			[e.id, c.code.toLowerCase()],
		);
		assert.deepEqual(
			preview.rows.map((r) => [r.ticket_id, r.price_minor, r.uses_left]),
			[
				[e.ticket, "25000", "4"],
				[e.other, "40000", "4"],
			],
		);
		const has = await cx.query<{ has: boolean }>(
			"SELECT app.event_has_coupons($1) AS has",
			[e.id],
		);
		assert.equal(has.rows[0]?.has, true);
		await cx.query("COMMIT");
	} catch (error) {
		await cx.query("ROLLBACK");
		throw error;
	} finally {
		cx.release();
	}
});
