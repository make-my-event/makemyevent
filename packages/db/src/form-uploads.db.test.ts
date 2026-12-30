import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";

/**
 * Files for a form's file question (form_uploads, app.start_form_upload,
 * app.finish_form_upload), against a real Postgres with every migration
 * applied. Each call runs as the server does: its own transaction, as
 * app_user, signed in as someone or as a visitor.
 *
 * Runs only when RUN_DB_TESTS=1 (CI), against DIRECT_URL: it commits rows,
 * which stay in that throwaway database.
 */

const run = process.env.RUN_DB_TESTS === "1" && process.env.DIRECT_URL;
const skip = run ? false : "RUN_DB_TESTS=1 and DIRECT_URL are needed";

let pool: pg.Pool;
const host = randomUUID();
const volunteer = randomUUID();
const MB = 1048576;

before(async () => {
	if (!run) return;
	pool = new pg.Pool({ connectionString: process.env.DIRECT_URL, max: 10 });
	await pool.query(
		`INSERT INTO users (id, email, display_name)
		 VALUES ($1, $2, 'Asha Host'), ($3, $4, 'Vol')`,
		[host, `host-${host}@test.local`, volunteer, `vol-${volunteer}@test.local`],
	);
});

after(async () => {
	await pool?.end();
});

/** A draft event with a file question taking PDFs up to 2 MB. */
async function event() {
	const id = randomUUID();
	const field = randomUUID();
	const ticket = randomUUID();
	await pool.query(
		`INSERT INTO events (id, host_user_id, slug, title)
		 VALUES ($1, $2, $3, 'Upload night')`,
		[id, host, `upload-${id}`],
	);
	await pool.query(
		"INSERT INTO ticket_types (id, event_id, name) VALUES ($1, $2, 'General')",
		[ticket, id],
	);
	await pool.query(
		`INSERT INTO form_fields (id, event_id, kind, label, position, settings)
		 VALUES ($1, $2, 'file', 'CV', 5, '{"accept":["pdf"],"maxSizeMb":2}')`,
		[field, id],
	);
	await pool.query(
		`INSERT INTO event_members (id, event_id, user_id, role, display_name, email, joined_at)
		 VALUES ($1, $2, $3, 'volunteer', 'Vol', $4, now())`,
		[randomUUID(), id, volunteer, `vol-${volunteer}@test.local`],
	);
	return { id, field, ticket };
}

/** Runs `work` as app_user: signed in as `user`, or a visitor for null. */
async function as<T>(
	user: string | null,
	work: (c: pg.PoolClient) => Promise<T>,
): Promise<T> {
	const c = await pool.connect();
	try {
		await c.query("BEGIN");
		await c.query("SET LOCAL ROLE app_user");
		if (user)
			await c.query(
				"SELECT set_config('app.user_id', $1, true), set_config('app.aal', 'aal2', true)",
				[user],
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

function start(
	user: string | null,
	e: { id: string; field: string },
	o: { type?: string; bytes?: number; field?: string } = {},
) {
	return as(user, async (c) => {
		const { rows } = await c.query<{ upload_id: string; upload_path: string }>(
			"SELECT * FROM app.start_form_upload($1, $2, 'cv.pdf', $3, $4)",
			[e.id, o.field ?? e.field, o.type ?? "pdf", o.bytes ?? MB],
		);
		const row = rows[0];
		assert.ok(row);
		return row;
	});
}

function finish(upload: string, type: string, bytes: number, path: string) {
	return as(null, (c) =>
		c.query("SELECT app.finish_form_upload($1, $2, $3, $4)", [
			upload,
			type,
			bytes,
			path,
		]),
	);
}

/** The message a refused call ends with. */
async function refusal(work: Promise<unknown>): Promise<string> {
	try {
		await work;
	} catch (error) {
		return (error as Error).message;
	}
	return "allowed";
}

test("a visitor can't upload to an event not taking registrations", {
	skip,
}, async () => {
	const e = await event();
	assert.equal(await refusal(start(null, e)), "upload: unavailable");
});

test("its manager can, to the event's own folder, pending until checked", {
	skip,
}, async () => {
	const e = await event();
	const { upload_id, upload_path } = await start(host, e);
	assert.equal(upload_path, `${e.id}/${upload_id}`);
	const { rows } = await pool.query(
		"SELECT status, type, bytes, name FROM form_uploads WHERE id = $1",
		[upload_id],
	);
	assert.deepEqual(rows[0], {
		status: "pending",
		type: "pdf",
		bytes: MB,
		name: "cv.pdf",
	});
});

test("the question must be a live file question of the event, and allow the file", {
	skip,
}, async () => {
	const e = await event();
	const other = await event();
	const text = randomUUID();
	await pool.query(
		`INSERT INTO form_fields (id, event_id, kind, label, position)
		 VALUES ($1, $2, 'short_text', 'Note', 6)`,
		[text, e.id],
	);
	assert.equal(
		await refusal(start(host, e, { type: "image" })),
		"upload: type",
	);
	assert.equal(
		await refusal(start(host, e, { bytes: 2 * MB + 1 })),
		"upload: too big",
	);
	assert.equal(
		await refusal(start(host, e, { field: other.field })),
		"upload: unavailable",
	);
	assert.equal(
		await refusal(start(host, e, { field: text })),
		"upload: unavailable",
	);
	await pool.query(
		"UPDATE form_fields SET archived_at = now(), position = NULL WHERE id = $1",
		[e.field],
	);
	assert.equal(await refusal(start(host, e)), "upload: unavailable");
});

test("finishing checks the folder, type and size again, and happens once", {
	skip,
}, async () => {
	const e = await event();
	const { upload_id, upload_path } = await start(host, e);
	const elsewhere = `${randomUUID()}/${upload_id}`;
	assert.equal(
		await refusal(finish(upload_id, "pdf", MB, elsewhere)),
		"upload: bad input",
	);
	assert.equal(
		await refusal(finish(upload_id, "image", MB, upload_path)),
		"upload: type",
	);
	assert.equal(
		await refusal(finish(upload_id, "pdf", 3 * MB, upload_path)),
		"upload: too big",
	);
	await finish(upload_id, "pdf", MB - 10, upload_path);
	const { rows } = await pool.query(
		"SELECT status, bytes FROM form_uploads WHERE id = $1",
		[upload_id],
	);
	assert.deepEqual(rows[0], { status: "ready", bytes: MB - 10 });
	assert.equal(
		await refusal(finish(upload_id, "pdf", MB, upload_path)),
		"upload: unavailable",
	);
});

test("managers read the rows; volunteers and visitors don't, and nobody writes", {
	skip,
}, async () => {
	const e = await event();
	const { upload_id } = await start(host, e);
	const count = (user: string | null) =>
		as(user, async (c) => {
			const { rows } = await c.query(
				"SELECT id FROM form_uploads WHERE event_id = $1",
				[e.id],
			);
			return rows.length;
		});
	assert.equal(await count(host), 1);
	assert.equal(await count(volunteer), 0);
	assert.equal(await count(null), 0);
	assert.match(
		await refusal(
			as(host, (c) =>
				c.query(
					`INSERT INTO form_uploads (event_id, field_id, path, name, type, bytes)
					 VALUES ($1, $2, $3, 'x.pdf', 'pdf', 1)`,
					[e.id, e.field, `${e.id}/${randomUUID()}`],
				),
			),
		),
		/permission denied/,
	);
	assert.match(
		await refusal(
			as(host, (c) =>
				c.query("UPDATE form_uploads SET status = 'ready' WHERE id = $1", [
					upload_id,
				]),
			),
		),
		/permission denied/,
	);
});

test("only a checked file attaches, and a deleted registration lets go of it", {
	skip,
}, async () => {
	const e = await event();
	const { upload_id, upload_path } = await start(host, e);
	const registration = randomUUID();
	await pool.query(
		`INSERT INTO registrations (id, event_id, ticket_type_id, attendee_name, attendee_email)
		 VALUES ($1, $2, $3, 'Guest', $4)`,
		[registration, e.id, e.ticket, `guest-${registration}@test.local`],
	);
	assert.match(
		await refusal(
			pool.query(
				"UPDATE form_uploads SET registration_id = $1, attached_at = now() WHERE id = $2",
				[registration, upload_id],
			),
		),
		/form_uploads_attached/,
	);
	await finish(upload_id, "pdf", MB, upload_path);
	await pool.query(
		"UPDATE form_uploads SET registration_id = $1, attached_at = now() WHERE id = $2",
		[registration, upload_id],
	);
	await pool.query("DELETE FROM registrations WHERE id = $1", [registration]);
	const { rows } = await pool.query(
		"SELECT registration_id FROM form_uploads WHERE id = $1",
		[upload_id],
	);
	assert.deepEqual(rows[0], { registration_id: null });
});

// ---- Answers take their files (20270116090000_form_upload_answers) -------

/** A published event a week out, taking registrations, with a file question. */
async function published(o: { closed?: boolean; ended?: boolean } = {}) {
	const id = randomUUID();
	const ticket = randomUUID();
	await pool.query(
		`INSERT INTO events (id, host_user_id, slug, title, time_zone, starts_at,
		   ends_at, currency, venue_name, registration_closes_at)
		 VALUES ($1, $2, $3, 'Portfolio day', 'Asia/Kolkata',
		   now() + make_interval(days => $4), now() + make_interval(days => $4, hours => 3),
		   'INR', 'White Room', CASE WHEN $5 THEN now() - interval '1 hour' END)`,
		[id, host, `portfolio-${id}`, o.ended ? -2 : 7, o.closed ?? false],
	);
	await pool.query(
		"INSERT INTO ticket_types (id, event_id, name) VALUES ($1, $2, 'General')",
		[ticket, id],
	);
	await pool.query("UPDATE events SET status = 'published' WHERE id = $1", [
		id,
	]);
	const field = randomUUID();
	await pool.query(
		`INSERT INTO form_fields (id, event_id, kind, label, position, settings)
		 VALUES ($1, $2, 'file', 'CV', 5, '{"accept":["pdf"],"maxSizeMb":2}')`,
		[field, id],
	);
	const { rows } = await pool.query<{ id: string; core: string }>(
		"SELECT id, core FROM form_fields WHERE event_id = $1 AND core IN ('name', 'email')",
		[id],
	);
	const core = (name: string) => rows.find((r) => r.core === name)?.id;
	return {
		id,
		field,
		ticket,
		nameField: core("name") as string,
		emailField: core("email") as string,
	};
}

type Published = Awaited<ReturnType<typeof published>>;

/** A checked upload for the event's file question, by a visitor. */
async function ready(e: { id: string; field: string }) {
	const { upload_id, upload_path } = await start(null, e);
	await finish(upload_id, "pdf", MB, upload_path);
	return upload_id;
}

/** Registers as the public page does: the files checked, then register_self. */
function register(e: Published, file: unknown) {
	const email = `guest-${randomUUID()}@test.local`;
	const answers = [
		{ field_id: e.nameField, value: "Ananya", other_text: null },
		{ field_id: e.emailField, value: email, other_text: null },
		// A blank answer is left out, as the page does.
		...(file === null
			? []
			: [{ field_id: e.field, value: file, other_text: null }]),
	];
	return as(null, async (c) => {
		await c.query("SELECT app.require_form_uploads($1, $2::jsonb)", [
			e.id,
			JSON.stringify(answers),
		]);
		const { rows } = await c.query<{ registration_id: string }>(
			"SELECT * FROM app.register_self($1, $2, 'Ananya', $3, $4::jsonb, false, 1, NULL)",
			[e.id, e.ticket, email, JSON.stringify(answers)],
		);
		const row = rows[0];
		assert.ok(row);
		return row.registration_id;
	});
}

async function holder(upload: string): Promise<string | null> {
	const { rows } = await pool.query<{ registration_id: string | null }>(
		"SELECT registration_id FROM form_uploads WHERE id = $1",
		[upload],
	);
	return rows[0]?.registration_id ?? null;
}

test("a published event with a file question takes uploads, until it ends", {
	skip,
}, async () => {
	// Registration closed, but a transferred ticket can still be accepted.
	const closed = await published({ closed: true });
	assert.ok((await start(null, closed)).upload_id);
	const ended = await published({ ended: true });
	assert.equal(await refusal(start(null, ended)), "upload: unavailable");
});

test("registering attaches the checked file to the registration", {
	skip,
}, async () => {
	const e = await published();
	const upload = await ready(e);
	const registration = await register(e, upload);
	assert.equal(await holder(upload), registration);
	const { rows } = await pool.query(
		"SELECT attached_at IS NOT NULL AS attached FROM form_uploads WHERE id = $1",
		[upload],
	);
	assert.deepEqual(rows[0], { attached: true });
});

test("a file not checked, of another question, or already taken is refused", {
	skip,
}, async () => {
	const e = await published();
	const other = await published();
	const pending = (await start(null, e)).upload_id;
	assert.equal(await refusal(register(e, pending)), "upload: not ready");
	assert.equal(
		await refusal(register(e, await ready(other))),
		"upload: not ready",
	);
	assert.equal(await refusal(register(e, "my-cv.pdf")), "upload: not ready");
	const taken = await ready(e);
	await register(e, taken);
	assert.equal(await refusal(register(e, taken)), "upload: not ready");
	// No file is fine when the question isn't required.
	assert.ok(await register(e, null));
});

test("changing or clearing the answer lets the old file go", {
	skip,
}, async () => {
	const e = await published();
	const first = await ready(e);
	const registration = await register(e, first);
	const second = await ready(e);
	await pool.query(
		`UPDATE registration_answers SET value = to_jsonb($1::text)
		 WHERE registration_id = $2 AND field_id = $3`,
		[second, registration, e.field],
	);
	assert.equal(await holder(first), null);
	assert.equal(await holder(second), registration);
	await pool.query(
		"DELETE FROM registration_answers WHERE registration_id = $1 AND field_id = $2",
		[registration, e.field],
	);
	assert.equal(await holder(second), null);
});

test("saving an answer never fails over its file (a payment being recorded)", {
	skip,
}, async () => {
	const e = await published();
	const registration = await register(e, null);
	const pending = (await start(null, e)).upload_id;
	await pool.query(
		`INSERT INTO registration_answers (registration_id, event_id, field_id, value)
		 VALUES ($1, $2, $3, to_jsonb($4::text))
		 ON CONFLICT (registration_id, field_id) DO UPDATE SET value = EXCLUDED.value`,
		[registration, e.id, e.field, pending],
	);
	assert.equal(await holder(pending), null);
});

test("a guest's ticket page sees only their own files", { skip }, async () => {
	const e = await published();
	const mine = await ready(e);
	const registration = await register(e, mine);
	const others = await register(e, await ready(e));
	const files = (r: string, ev = e.id) =>
		as(null, async (c) => {
			const { rows } = await c.query<{ id: string }>(
				"SELECT id FROM app.guest_uploads($1, $2)",
				[r, ev],
			);
			return rows.map((row) => row.id);
		});
	assert.deepEqual(await files(registration), [mine]);
	assert.equal((await files(others)).includes(mine), false);
	// The registration of another event's link shows nothing.
	assert.deepEqual(await files(registration, (await published()).id), []);
});

// ---- Clean-up (20270118090000_form_upload_cleanup) -----------------------

/** Runs as the nightly job's role. */
async function asJob<T>(work: (c: pg.PoolClient) => Promise<T>): Promise<T> {
	const c = await pool.connect();
	try {
		await c.query("BEGIN");
		await c.query("SET LOCAL ROLE app_retention");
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

const pathOf = async (upload: string) =>
	(
		await pool.query<{ path: string }>(
			"SELECT path FROM form_uploads WHERE id = $1",
			[upload],
		)
	).rows[0]?.path as string;

const trashed = async (paths: string[]) =>
	(
		await pool.query<{ path: string }>(
			"SELECT path FROM form_upload_trash WHERE path = ANY ($1)",
			[paths],
		)
	).rows
		.map((r) => r.path)
		.sort();

/** A checkout naming the upload in its answers. */
async function order(
	e: Published,
	upload: string,
	status: string,
	expires: string,
) {
	await pool.query(
		`INSERT INTO orders (event_id, ticket_type_id, purchaser_name, purchaser_email,
		   purchaser_phone, answers, currency, fee_paid_by, price_minor,
		   gateway_fee_minor, platform_fee_minor, total_minor, organizer_share_minor,
		   status, expires_at)
		 VALUES ($1, $2, 'Buyer', $3, '+919999999999', $4::jsonb, 'INR', 'guest',
		   10000, 0, 0, 10000, 10000, $5, now() + $6::interval)`,
		[
			e.id,
			e.ticket,
			`buyer-${randomUUID()}@test.local`,
			JSON.stringify([{ field_id: e.field, value: upload, other_text: null }]),
			status,
			expires,
		],
	);
}

test("loose uploads go after a day; held, new and in-checkout ones stay", {
	skip,
}, async () => {
	const e = await published();
	const held = await ready(e);
	await register(e, held);
	const loose = await ready(e);
	const fresh = await ready(e);
	const pending = (await start(null, e)).upload_id;
	const paying = await ready(e);
	await order(e, paying, "pending", "30 minutes");
	const lately = await ready(e);
	await order(e, lately, "expired", "-1 day");
	const lapsed = await ready(e);
	await order(e, lapsed, "expired", "-10 days");
	const all = [held, loose, fresh, pending, paying, lately, lapsed];
	const paths = new Map(
		await Promise.all(all.map(async (id) => [id, await pathOf(id)] as const)),
	);
	await pool.query(
		"UPDATE form_uploads SET created_at = now() - interval '2 days' WHERE id = ANY ($1) AND id <> $2",
		[all, fresh],
	);

	await asJob((c) => c.query("SELECT app.retention_loose_uploads(1000)"));

	const { rows } = await pool.query<{ id: string }>(
		"SELECT id FROM form_uploads WHERE id = ANY ($1)",
		[all],
	);
	assert.deepEqual(
		rows.map((r) => r.id).sort(),
		[held, fresh, paying, lately].sort(),
	);
	const gone = [loose, pending, lapsed].map((id) => paths.get(id) as string);
	assert.deepEqual(
		await trashed([...gone, `${paths.get(pending)}.webp`]),
		[...gone, `${paths.get(pending)}.webp`].sort(),
	);
});

test("a deleted event leaves its files to remove, until storage confirms", {
	skip,
}, async () => {
	const e = await event();
	const { upload_id, upload_path } = await start(host, e);
	await finish(upload_id, "pdf", MB, upload_path);
	const path = await pathOf(upload_id);
	await pool.query("DELETE FROM events WHERE id = $1", [e.id]);
	assert.deepEqual(await trashed([path]), [path]);

	const listed = await asJob(async (c) =>
		(
			await c.query<{ p: string }>(
				"SELECT p FROM app.retention_trash(100000) p",
			)
		).rows.map((r) => r.p),
	);
	assert.ok(listed.includes(path));
	await asJob((c) => c.query("SELECT app.retention_trash_done($1)", [[path]]));
	assert.deepEqual(await trashed([path]), []);
});

test("the site's own role can't see or run the clean-up", {
	skip,
}, async () => {
	assert.match(
		await refusal(as(null, (c) => c.query("SELECT * FROM form_upload_trash"))),
		/permission denied/,
	);
	assert.match(
		await refusal(
			as(null, (c) => c.query("SELECT app.retention_loose_uploads(10)")),
		),
		/permission denied/,
	);
});
