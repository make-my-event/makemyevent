import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";

/**
 * Guests registering themselves (app.register_self) and the rules for
 * publishing, against a real Postgres with every migration applied.
 *
 * Each registration runs as the public page does: its own transaction, as
 * app_user, as a visitor (no app.user_id) unless a test says otherwise.
 *
 * Runs only when RUN_DB_TESTS=1 (CI), against DIRECT_URL: it commits rows,
 * which stay in that throwaway database.
 */

const run = process.env.RUN_DB_TESTS === "1" && process.env.DIRECT_URL;
const skip = run ? false : "RUN_DB_TESTS=1 and DIRECT_URL are needed";

let pool: pg.Pool;
const host = randomUUID();
const hostEmail = `host-${host}@test.local`;

before(async () => {
	if (!run) return;
	pool = new pg.Pool({ connectionString: process.env.DIRECT_URL, max: 40 });
	await pool.query(
		"INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'Asha Host')",
		[host, hostEmail],
	);
});

after(async () => {
	await pool?.end();
});

type EventOptions = {
	capacity?: number | null;
	price?: number;
	inviteOnly?: boolean;
	waitlist?: boolean;
	ticketClosed?: boolean;
	/** Most per booking: group booking on. */
	perBooking?: number;
	ticketCapacity?: number | null;
	publish?: boolean;
	opensInHours?: number;
	closesInHours?: number;
	paused?: boolean;
};

/** A published, in-person event a week out, with one free ticket. */
async function event(o: EventOptions = {}) {
	const id = randomUUID();
	const ticket = randomUUID();
	await pool.query(
		`INSERT INTO events (id, host_user_id, slug, title, capacity, time_zone,
		   starts_at, ends_at, currency, venue_name, registration_opens_at,
		   registration_closes_at, registration_paused_at)
		 VALUES ($1, $2, $3, 'Open night', $4, 'Asia/Kolkata',
		   now() + interval '7 days', now() + interval '7 days 3 hours', 'INR', 'White Room',
		   now() + make_interval(hours => $5), now() + make_interval(hours => $6),
		   CASE WHEN $7 THEN now() END)`,
		[
			id,
			host,
			`open-${id}`,
			o.capacity === undefined ? null : o.capacity,
			o.opensInHours ?? -1,
			o.closesInHours ?? 24,
			o.paused ?? false,
		],
	);
	await pool.query(
		`INSERT INTO ticket_types (id, event_id, name, price_minor, invite_only,
		   waitlist_enabled, closed_at, max_per_person, capacity, booking)
		 VALUES ($1, $2, 'General', $3, $4, $5, CASE WHEN $6 THEN now() END, $7, $8,
		   CASE WHEN $7::int IS NULL THEN 'one' ELSE 'group' END)`,
		[
			ticket,
			id,
			o.price ?? 0,
			o.inviteOnly ?? false,
			o.waitlist ?? false,
			o.ticketClosed ?? false,
			o.perBooking ?? null,
			o.ticketCapacity ?? null,
		],
	);
	if (o.publish !== false)
		await pool.query("UPDATE events SET status = 'published' WHERE id = $1", [
			id,
		]);
	const { rows } = await pool.query<{ id: string; core: string }>(
		"SELECT id, core FROM form_fields WHERE event_id = $1 AND core IS NOT NULL",
		[id],
	);
	const field = (core: string) => {
		const found = rows.find((r) => r.core === core);
		assert.ok(found, `the ${core} question`);
		return found.id;
	};
	return { id, ticket, nameField: field("name"), emailField: field("email") };
}

type Result = {
	registration_id: string;
	ticket_code: string;
	outcome: string;
	send_pass: boolean;
};

/** One registration, as the page sends it, in its own transaction. */
async function register(
	e: { id: string; ticket: string; nameField: string; emailField: string },
	email: string,
	options: {
		waitlist?: boolean;
		userId?: string;
		answers?: unknown[];
		quantity?: number;
	} = {},
): Promise<Result> {
	const rows = await book(e, email, options);
	const row = rows[0];
	assert.ok(row);
	return row;
}

/** A booking: one row per place, in seat order. */
async function book(
	e: { id: string; ticket: string; nameField: string; emailField: string },
	email: string,
	options: {
		waitlist?: boolean;
		userId?: string;
		answers?: unknown[];
		quantity?: number;
	} = {},
): Promise<Result[]> {
	const c = await pool.connect();
	try {
		await c.query("BEGIN");
		await c.query("SET LOCAL ROLE app_user");
		if (options.userId)
			await c.query(
				"SELECT set_config('app.user_id', $1, true), set_config('app.aal', 'aal1', true)",
				[options.userId],
			);
		const answers = options.answers ?? [
			{ field_id: e.nameField, value: "Ananya", other_text: null },
			{ field_id: e.emailField, value: email, other_text: null },
		];
		const { rows } = await c.query<Result>(
			"SELECT * FROM app.register_self($1, $2, $3, $4, $5::jsonb, $6, $7, NULL)",
			[
				e.id,
				e.ticket,
				"Ananya",
				email,
				JSON.stringify(answers),
				options.waitlist ?? false,
				options.quantity ?? 1,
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

/** The refusal's message, or "ok". */
async function outcome(work: Promise<unknown>): Promise<string> {
	try {
		await work;
		return "ok";
	} catch (error) {
		return (error as Error).message;
	}
}

const guest = () => `guest-${randomUUID()}@test.local`;

test("a visitor registers for a free ticket, once per email", {
	skip,
}, async () => {
	const e = await event();
	const email = guest();
	const first = await register(e, email.toUpperCase());
	assert.equal(first.outcome, "registered");
	assert.equal(first.send_pass, true);

	const { rows } = await pool.query(
		`SELECT r.attendee_email, r.source, r.status, r.user_id,
		   (SELECT count(*) FROM registration_answers a WHERE a.registration_id = r.id)::int AS answers,
		   (SELECT registered_count FROM ticket_types WHERE id = r.ticket_type_id)::int AS counted
		 FROM registrations r WHERE r.id = $1`,
		[first.registration_id],
	);
	assert.deepEqual(rows[0], {
		attendee_email: email,
		source: "self",
		status: "confirmed",
		user_id: null,
		answers: 2,
		counted: 1,
	});

	// Again: the same place, and no second email within the minute.
	const again = await register(e, email);
	assert.deepEqual(again, {
		registration_id: first.registration_id,
		ticket_code: first.ticket_code,
		outcome: "exists",
		send_pass: false,
		attendee_name: "Ananya",
		attendee_email: email,
	});
});

test("each closed state refuses", { skip }, async () => {
	const cases: [EventOptions, string][] = [
		[{ publish: false }, "registration: unavailable"],
		[{ inviteOnly: true }, "registration: invite only"],
		[{ ticketClosed: true }, "registration: ticket closed"],
		[{ paused: true }, "registration: paused"],
		[{ opensInHours: 5 }, "registration: not open"],
		[{ opensInHours: -3, closesInHours: -1 }, "registration: closed"],
	];
	for (const [options, expected] of cases) {
		const e = await event(options);
		assert.equal(await outcome(register(e, guest())), expected, expected);
	}

	const cancelled = await event();
	await pool.query("UPDATE events SET status = 'cancelled' WHERE id = $1", [
		cancelled.id,
	]);
	assert.equal(
		await outcome(register(cancelled, guest())),
		"registration: cancelled",
	);

	// A ticket from another event is no ticket here.
	const a = await event();
	const b = await event();
	assert.equal(
		await outcome(register({ ...a, ticket: b.ticket }, guest())),
		"registration: unavailable",
	);
});

test("a paid ticket goes through checkout", { skip }, async () => {
	// Rolled back before commit, where a paid ticket's phone-question rule
	// is checked: only register_self's own refusal is under test here.
	const e = await event();
	const c = await pool.connect();
	try {
		await c.query("BEGIN");
		await c.query("UPDATE ticket_types SET price_minor = 50000 WHERE id = $1", [
			e.ticket,
		]);
		await c.query("SET LOCAL ROLE app_user");
		assert.equal(
			await outcome(
				c.query(
					"SELECT * FROM app.register_self($1, $2, 'Ananya', $3, '[]'::jsonb, false, 1, NULL)",
					[e.id, e.ticket, guest()],
				),
			),
			"registration: paid",
		);
	} finally {
		await c.query("ROLLBACK");
		c.release();
	}
});

test("answers must be to this event's live questions", { skip }, async () => {
	const e = await event();
	const other = await event();
	assert.equal(
		await outcome(
			register(e, guest(), {
				answers: [{ field_id: other.nameField, value: "x", other_text: null }],
			}),
		),
		"registration: bad input",
	);
	assert.equal(
		await outcome(
			register(e, guest(), {
				answers: [
					{ field_id: e.nameField, value: "x", other_text: null },
					{ field_id: e.nameField, value: "y", other_text: null },
				],
			}),
		),
		"registration: bad input",
	);
});

test("the waiting list only where the ticket keeps one", { skip }, async () => {
	const none = await event({ capacity: 1 });
	assert.equal(
		await outcome(register(none, guest(), { waitlist: true })),
		"registration: no waitlist",
	);

	const kept = await event({ capacity: 1, waitlist: true });
	await register(kept, guest());
	assert.equal(await outcome(register(kept, guest())), "event full");
	const listed = await register(kept, guest(), { waitlist: true });
	assert.equal(listed.outcome, "waitlisted");
	assert.equal(listed.send_pass, false);
});

test("blocked emails and phones are refused", { skip }, async () => {
	const e = await event();
	const blocked = guest();
	await pool.query(
		"INSERT INTO blocked_contacts (event_id, kind, value) VALUES ($1, 'email', $2), ($1, 'phone', '+919847012345')",
		[e.id, blocked],
	);
	assert.equal(await outcome(register(e, blocked)), "blocked contact");

	const phone = randomUUID();
	await pool.query(
		`INSERT INTO form_fields (id, event_id, kind, label, position)
		 VALUES ($1, $2, 'phone', 'Phone', 5)`,
		[phone, e.id],
	);
	const email = guest();
	assert.equal(
		await outcome(
			register(e, email, {
				answers: [
					{ field_id: e.nameField, value: "Ananya", other_text: null },
					{ field_id: e.emailField, value: email, other_text: null },
					{ field_id: phone, value: "+919847012345", other_text: null },
				],
			}),
		),
		"blocked contact",
	);
});

test("the place is theirs only when the session's email matches", {
	skip,
}, async () => {
	const e = await event();
	const mine = await register(e, hostEmail, { userId: host });
	const someoneElse = await register(e, guest(), { userId: host });
	const { rows } = await pool.query<{ id: string; user_id: string | null }>(
		"SELECT id, user_id FROM registrations WHERE id = ANY($1::uuid[])",
		[[mine.registration_id, someoneElse.registration_id]],
	);
	const owner = (id: string) => rows.find((r) => r.id === id)?.user_id;
	assert.equal(owner(mine.registration_id), host);
	assert.equal(owner(someoneElse.registration_id), null);
});

test("concurrent guests never take more places than there are", {
	skip,
}, async () => {
	const e = await event({ capacity: 10 });
	const results = await Promise.all(
		Array.from({ length: 30 }, () => outcome(register(e, guest()))),
	);
	assert.equal(results.filter((r) => r === "ok").length, 10);
	assert.equal(results.filter((r) => r === "event full").length, 20);
	const { rows } = await pool.query<{ n: number }>(
		"SELECT count(*)::int AS n FROM registrations WHERE event_id = $1 AND status = 'confirmed'",
		[e.id],
	);
	assert.equal(rows[0]?.n, 10);
});

test("group booking: one form, a place and code for each, answers once", {
	skip,
}, async () => {
	const e = await event({ perBooking: 4 });
	const email = guest();
	const rows = await book(e, email, { quantity: 3 });
	assert.equal(rows.length, 3);
	assert.ok(rows.every((r) => r.outcome === "registered" && r.send_pass));
	assert.equal(new Set(rows.map((r) => r.ticket_code)).size, 3);
	const { rows: stored } = await pool.query<{
		booking_id: string | null;
		booking_seat: number | null;
		answers: number;
	}>(
		`SELECT r.booking_id, r.booking_seat,
		   (SELECT count(*)::int FROM registration_answers a
		     WHERE a.registration_id = r.id) AS answers
		   FROM registrations r WHERE r.event_id = $1 ORDER BY r.booking_seat`,
		[e.id],
	);
	assert.equal(new Set(stored.map((r) => r.booking_id)).size, 1);
	assert.ok(stored[0]?.booking_id);
	assert.deepEqual(
		stored.map((r) => [r.booking_seat, r.answers]),
		[
			[1, 2],
			[2, 0],
			[3, 0],
		],
	);
	// The same email again: every place of the booking, nothing new.
	const again = await book(e, email, { quantity: 2 });
	assert.equal(again.length, 3);
	assert.ok(again.every((r) => r.outcome === "exists"));
});

test("group booking: within the ticket's limit and the places left", {
	skip,
}, async () => {
	const off = await event();
	assert.equal(
		await outcome(book(off, guest(), { quantity: 2 })),
		"registration: too many",
	);
	// Four places, at most four in one booking (a limit can't pass the
	// ticket's own places).
	const e = await event({ perBooking: 4, ticketCapacity: 4 });
	assert.equal(
		await outcome(book(e, guest(), { quantity: 6 })),
		"registration: too many",
	);
	assert.equal(await outcome(book(e, guest(), { quantity: 3 })), "ok");
	assert.equal(
		await outcome(book(e, guest(), { quantity: 2 })),
		"registration: only 1 left",
	);
	assert.equal(
		await outcome(book(e, guest(), { quantity: 2, waitlist: true })),
		"registration: bad input",
	);
	assert.equal(await outcome(book(e, guest(), { quantity: 1 })), "ok");
	assert.equal(await outcome(book(e, guest(), { quantity: 1 })), "ticket full");
});

test("concurrent group bookings never take more places than there are", {
	skip,
}, async () => {
	const e = await event({ capacity: 10, perBooking: 3 });
	const results = await Promise.all(
		Array.from({ length: 20 }, () =>
			outcome(book(e, guest(), { quantity: 3 })),
		),
	);
	// 3 + 3 + 3 = 9; the tenth place is too few for anyone asking for 3.
	assert.equal(results.filter((r) => r === "ok").length, 3);
	const { rows } = await pool.query<{ n: number }>(
		"SELECT count(*)::int AS n FROM registrations WHERE event_id = $1 AND status = 'confirmed'",
		[e.id],
	);
	assert.equal(rows[0]?.n, 9);
});

test("no one inserts a self registration directly", { skip }, async () => {
	const e = await event();
	const c = await pool.connect();
	try {
		await c.query("BEGIN");
		await c.query("SET LOCAL ROLE app_user");
		const result = await outcome(
			c.query(
				`INSERT INTO registrations (event_id, ticket_type_id, attendee_name, attendee_email, source)
				 VALUES ($1, $2, 'Sneaky', 'sneaky@test.local', 'self')`,
				[e.id, e.ticket],
			),
		);
		assert.match(result, /row-level security/);
	} finally {
		await c.query("ROLLBACK");
		c.release();
	}
});

test("publishing needs a date, place and currency, and no file question", {
	skip,
}, async () => {
	const id = randomUUID();
	await pool.query(
		"INSERT INTO events (id, host_user_id, slug, title) VALUES ($1, $2, $3, 'Bare')",
		[id, host, `bare-${id}`],
	);
	assert.match(
		await outcome(
			pool.query("UPDATE events SET status = 'published' WHERE id = $1", [id]),
		),
		/events_public_is_complete/,
	);

	const e = await event({ publish: false });
	const file = randomUUID();
	await pool.query(
		`INSERT INTO form_fields (id, event_id, kind, label, position)
		 VALUES ($1, $2, 'file', 'CV', 5)`,
		[file, e.id],
	);
	assert.equal(
		await outcome(
			pool.query("UPDATE events SET status = 'published' WHERE id = $1", [
				e.id,
			]),
		),
		"form has a file question",
	);
	await pool.query(
		"UPDATE form_fields SET archived_at = now(), position = NULL WHERE id = $1",
		[file],
	);
	await pool.query("UPDATE events SET status = 'published' WHERE id = $1", [
		e.id,
	]);
	assert.equal(
		await outcome(
			pool.query(
				`INSERT INTO form_fields (id, event_id, kind, label, position)
				 VALUES ($1, $2, 'file', 'CV', 6)`,
				[randomUUID(), e.id],
			),
		),
		"file question on a published event",
	);

	const { rows } = await pool.query<{ published: boolean; audited: number }>(
		`SELECT published_at IS NOT NULL AS published,
		   (SELECT count(*)::int FROM audit_log
		     WHERE event_id = $1 AND action = 'event.status') AS audited
		 FROM events WHERE id = $1`,
		[e.id],
	);
	assert.deepEqual(rows[0], { published: true, audited: 1 });

	assert.equal(
		await outcome(
			pool.query(
				"INSERT INTO events (host_user_id, slug, title, status) VALUES ($1, $2, 'Early', 'published')",
				[host, `early-${randomUUID()}`],
			),
		),
		"an event starts as a draft",
	);
});

test("visitors see hosts' names, roles and organization pages, nothing else", {
	skip,
}, async () => {
	const e = await event();
	const c = await pool.connect();
	try {
		await c.query("BEGIN");
		await c.query("SET LOCAL ROLE app_user");
		const { rows, fields } = await c.query(
			"SELECT * FROM app.public_hosts($1)",
			[e.id],
		);
		assert.deepEqual(
			fields.map((f) => f.name),
			["name", "role", "handle", "logo_path"],
		);
		// A personal event: the person's name, no organization page or logo.
		assert.deepEqual(rows, [
			{ name: "Asha Host", role: "host", handle: null, logo_path: null },
		]);

		const draft = await event({ publish: false });
		const hidden = await c.query("SELECT * FROM app.public_hosts($1)", [
			draft.id,
		]);
		assert.equal(hidden.rows.length, 0);
	} finally {
		await c.query("ROLLBACK");
		c.release();
	}
});
