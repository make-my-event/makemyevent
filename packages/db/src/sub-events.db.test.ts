import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";

/**
 * Sub-events (20270121090000_sub_events): a main event's sub-events, against a
 * real Postgres with every migration. One level, the same owner, at most 30
 * (also with many added at once), the main event's team managing them, hidden
 * and closed to registration while the main event is hidden, and a main event
 * with sub-events kept from being deleted or removed. parent_id is written
 * only by the three functions.
 *
 * Runs only when RUN_DB_TESTS=1 (CI), against DIRECT_URL.
 */

const run = process.env.RUN_DB_TESTS === "1" && process.env.DIRECT_URL;
const skip = run ? false : "RUN_DB_TESTS=1 and DIRECT_URL are needed";

let pool: pg.Pool;

before(async () => {
	if (!run) return;
	pool = new pg.Pool({ connectionString: process.env.DIRECT_URL, max: 12 });
});

after(async () => {
	await pool?.end();
});

async function person(name = "Person"): Promise<string> {
	const id = randomUUID();
	await pool.query(
		"INSERT INTO users (id, email, display_name) VALUES ($1, $2, $3)",
		[id, `${name.toLowerCase()}-${id}@test.local`, name],
	);
	return id;
}

async function organization(owner: string): Promise<string> {
	const id = randomUUID();
	await pool.query(
		"INSERT INTO organizations (id, owner_user_id, handle, name) VALUES ($1, $2, $3, 'Fest org')",
		[id, owner, `fest-${id.slice(0, 8)}`],
	);
	return id;
}

/** A published event a week out, with one free ticket, as postgres. */
async function event(
	host: string,
	o: { org?: string | null; publish?: boolean; title?: string } = {},
): Promise<string> {
	const id = randomUUID();
	await pool.query(
		`INSERT INTO events (id, host_user_id, organization_id, slug, title, time_zone,
		   starts_at, ends_at, currency, venue_name, venue_address,
		   registration_opens_at, registration_closes_at)
		 VALUES ($1, $2, $3, $4, $5, 'Asia/Kolkata',
		   now() + interval '7 days', now() + interval '7 days 3 hours', 'INR',
		   'Campus', 'MANAGE, Hyderabad', now() - interval '1 hour', now() + interval '1 day')`,
		[id, host, o.org ?? null, `ev-${id}`, o.title ?? "Fest"],
	);
	if (o.publish !== false)
		await pool.query("UPDATE events SET status = 'published' WHERE id = $1", [
			id,
		]);
	return id;
}

/** Runs `work` as app_user, as this person (at the second step by default). */
async function as<T>(
	userId: string | null,
	work: (c: pg.PoolClient) => Promise<T>,
	aal: "aal1" | "aal2" = "aal2",
): Promise<T> {
	const c = await pool.connect();
	try {
		await c.query("BEGIN");
		await c.query("SET LOCAL ROLE app_user");
		if (userId)
			await c.query(
				"SELECT set_config('app.user_id', $1, true), set_config('app.aal', $2, true)",
				[userId, aal],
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

async function outcome(work: Promise<unknown>): Promise<string> {
	try {
		await work;
		return "ok";
	} catch (error) {
		return (error as Error).message;
	}
}

async function createSub(
	userId: string,
	main: string,
	title = "Hackathon",
): Promise<string> {
	const made = await as(userId, (c) =>
		c.query<{ id: string | null }>(
			"SELECT app.create_sub_event($1, $2, $3) AS id",
			[main, `sub-${randomUUID()}`, title],
		),
	);
	const id = made.rows[0]?.id;
	assert.ok(id, "a sub-event id");
	return id;
}

/** Publishes a sub-event as postgres: a time, a room and a free ticket. */
async function publish(id: string): Promise<string> {
	await pool.query(
		`UPDATE events SET starts_at = now() + interval '7 days',
		   ends_at = now() + interval '7 days 2 hours', venue_name = 'Room 204',
		   registration_opens_at = now() - interval '1 hour',
		   registration_closes_at = now() + interval '1 day'
		 WHERE id = $1`,
		[id],
	);
	const ticket = randomUUID();
	await pool.query(
		"INSERT INTO ticket_types (id, event_id, name, price_minor) VALUES ($1, $2, 'Entry', 0)",
		[ticket, id],
	);
	await pool.query("UPDATE events SET status = 'published' WHERE id = $1", [
		id,
	]);
	return ticket;
}

async function registerVisitor(event: string, ticket: string): Promise<void> {
	const { rows } = await pool.query<{ id: string; core: string }>(
		"SELECT id, core FROM form_fields WHERE event_id = $1 AND core IS NOT NULL",
		[event],
	);
	const email = `guest-${randomUUID()}@test.local`;
	const answers = rows.map((r) => ({
		field_id: r.id,
		value: r.core === "email" ? email : "Ananya",
		other_text: null,
	}));
	await as(null, (c) =>
		c.query(
			"SELECT * FROM app.register_self($1, $2, 'Ananya', $3, $4::jsonb, false, 1, NULL)",
			[event, ticket, email, JSON.stringify(answers)],
		),
	);
}

test("a sub-event starts from its main event, with its questions", {
	skip,
}, async () => {
	const owner = await person("Owner");
	const org = await organization(owner);
	const main = await event(owner, { org });
	await pool.query(
		"INSERT INTO form_fields (event_id, kind, label, position) VALUES ($1, 'short_text', 'College', 5)",
		[main],
	);
	const sub = await createSub(owner, main);
	const { rows } = await pool.query(
		`SELECT parent_id, organization_id, status, time_zone, currency,
		   venue_address, listed FROM events WHERE id = $1`,
		[sub],
	);
	assert.deepEqual(rows[0], {
		parent_id: main,
		organization_id: org,
		status: "draft",
		time_zone: "Asia/Kolkata",
		currency: "INR",
		venue_address: "MANAGE, Hyderabad",
		listed: false,
	});
	const mainQuestions = await pool.query<{ label: string }>(
		"SELECT label FROM form_fields WHERE event_id = $1 AND archived_at IS NULL ORDER BY label",
		[main],
	);
	const subQuestions = await pool.query<{ label: string }>(
		"SELECT label FROM form_fields WHERE event_id = $1 AND archived_at IS NULL ORDER BY label",
		[sub],
	);
	assert.deepEqual(subQuestions.rows, mainQuestions.rows);
	const audit = await pool.query(
		"SELECT action FROM audit_log WHERE event_id = $1 AND target_id = $2",
		[main, sub],
	);
	assert.deepEqual(audit.rows, [{ action: "sub_event.create" }]);
});

test("one level only", { skip }, async () => {
	const owner = await person();
	const main = await event(owner);
	const sub = await createSub(owner, main);
	assert.equal(await outcome(createSub(owner, sub)), "sub-event: one level");
	// A main event with sub-events can't become someone's sub-event.
	const other = await event(owner);
	assert.equal(
		await outcome(
			as(owner, (c) =>
				c.query("SELECT app.move_sub_event_in($1, $2)", [other, main]),
			),
		),
		"sub-event: has sub-events",
	);
});

test("the same owner only", { skip }, async () => {
	const owner = await person();
	const main = await event(owner, { org: await organization(owner) });
	const elsewhere = await event(owner, { org: await organization(owner) });
	assert.equal(
		await outcome(
			as(owner, (c) =>
				c.query("SELECT app.move_sub_event_in($1, $2)", [main, elsewhere]),
			),
		),
		"sub-event: other owner",
	);
	// Its own events, with no organization, move in fine.
	const personal = await event(owner);
	const mine = await event(owner);
	await as(owner, (c) =>
		c.query("SELECT app.move_sub_event_in($1, $2)", [personal, mine]),
	);
	const { rows } = await pool.query(
		"SELECT parent_id FROM events WHERE id = $1",
		[mine],
	);
	assert.equal(rows[0].parent_id, personal);
});

test("forty added at once for a cap of thirty: thirty", { skip }, async () => {
	const owner = await person();
	const main = await event(owner);
	const results = await Promise.all(
		Array.from({ length: 40 }, (_, i) =>
			outcome(createSub(owner, main, `Event ${i}`)),
		),
	);
	const unexpected = results.filter(
		(r) => r !== "ok" && r !== "sub-event: limit",
	);
	assert.deepEqual(unexpected, []);
	assert.equal(results.filter((r) => r === "ok").length, 30);
	assert.equal(results.filter((r) => r === "sub-event: limit").length, 10);
	const { rows } = await pool.query(
		"SELECT count(*)::int AS n FROM events WHERE parent_id = $1",
		[main],
	);
	assert.equal(rows[0].n, 30);
});

test("the main event's team manages its sub-events; a sub-event's own member sees only it", {
	skip,
}, async () => {
	const owner = await person("Owner");
	const helper = await person("Helper");
	const clubLead = await person("Club");
	const main = await event(owner);
	const sub = await createSub(owner, main);
	const sibling = await createSub(owner, main, "Quiz");
	const email = async (id: string) =>
		(await pool.query("SELECT email FROM users WHERE id = $1", [id])).rows[0]
			.email;
	await pool.query(
		"INSERT INTO event_members (event_id, email, display_name, role, user_id, joined_at) VALUES ($1, $2, 'Helper', 'organizer', $3, now())",
		[main, await email(helper), helper],
	);
	await pool.query(
		"INSERT INTO event_members (event_id, email, display_name, role, user_id, joined_at) VALUES ($1, $2, 'Club', 'organizer', $3, now())",
		[sub, await email(clubLead), clubLead],
	);

	// The main event's organizer reads and edits the draft sub-event.
	const seen = await as(helper, (c) =>
		c.query("SELECT id FROM events WHERE id = ANY($1) ORDER BY id", [
			[sub, sibling],
		]),
	);
	assert.equal(seen.rows.length, 2);
	const edited = await as(helper, (c) =>
		c.query("UPDATE events SET title = 'Agri hackathon' WHERE id = $1", [sub]),
	);
	assert.equal(edited.rowCount, 1);
	const role = await as(helper, (c) =>
		c.query("SELECT app.team_role($1) AS role", [sub]),
	);
	assert.equal(role.rows[0].role, "organizer");

	// The sub-event's own member: that sub-event, not the main or its sibling.
	const theirs = await as(clubLead, (c) =>
		c.query("SELECT id FROM events WHERE id = ANY($1)", [[main, sub, sibling]]),
	);
	// The main event is published, so anyone sees its page; the draft
	// sibling stays hidden.
	assert.deepEqual(theirs.rows.map((r) => r.id).sort(), [main, sub].sort());
	const onMain = await as(clubLead, (c) =>
		c.query("SELECT app.manages_event($1) AS yes", [main]),
	);
	assert.equal(onMain.rows[0].yes, false);
	const onSibling = await as(clubLead, (c) =>
		c.query("SELECT app.manages_event($1) AS yes", [sibling]),
	);
	assert.equal(onSibling.rows[0].yes, false);

	// Below the second step, an organizer manages nothing, as anywhere.
	const below = await as(
		helper,
		(c) => c.query("SELECT app.manages_event($1) AS yes", [sub]),
		"aal1",
	);
	assert.equal(below.rows[0].yes, false);
});

test("hidden and closed while the main event is hidden; closed once it is cancelled", {
	skip,
}, async () => {
	const owner = await person();
	const main = await event(owner, { publish: false });
	const sub = await createSub(owner, main);
	const ticket = await publish(sub);

	const hidden = await as(null, (c) =>
		c.query("SELECT id FROM events WHERE id = $1", [sub]),
	);
	assert.equal(hidden.rows.length, 0);
	const hiddenTickets = await as(null, (c) =>
		c.query("SELECT id FROM ticket_types WHERE event_id = $1", [sub]),
	);
	assert.equal(hiddenTickets.rows.length, 0);
	assert.equal(
		await outcome(registerVisitor(sub, ticket)),
		"registration: unavailable",
	);

	await pool.query(
		"UPDATE events SET status = 'published', venue_name = 'Campus' WHERE id = $1",
		[main],
	);
	const shown = await as(null, (c) =>
		c.query("SELECT id FROM events WHERE id = $1", [sub]),
	);
	assert.equal(shown.rows.length, 1);
	assert.equal(await outcome(registerVisitor(sub, ticket)), "ok");

	await pool.query("UPDATE events SET status = 'cancelled' WHERE id = $1", [
		main,
	]);
	assert.equal(
		await outcome(registerVisitor(sub, ticket)),
		"registration: cancelled",
	);
});

test("a main event with sub-events is neither deleted nor removed", {
	skip,
}, async () => {
	const owner = await person();
	const main = await event(owner, { publish: false });
	const sub = await createSub(owner, main);
	assert.equal(
		await outcome(pool.query("DELETE FROM events WHERE id = $1", [main])),
		"sub-event: main event has sub-events",
	);
	assert.equal(
		await outcome(
			pool.query("UPDATE events SET removed_at = now() WHERE id = $1", [main]),
		),
		"sub-event: main event has sub-events",
	);
	// The draft sub-event goes; then the main event can.
	await as(owner, (c) => c.query("DELETE FROM events WHERE id = $1", [sub]));
	await as(owner, (c) => c.query("DELETE FROM events WHERE id = $1", [main]));
	const { rows } = await pool.query(
		"SELECT count(*)::int AS n FROM events WHERE id = ANY($1)",
		[[main, sub]],
	);
	assert.equal(rows[0].n, 0);
});

test("parent_id is written only through the functions", { skip }, async () => {
	const owner = await person();
	const main = await event(owner, { publish: false });
	const other = await event(owner, { publish: false });
	assert.match(
		await outcome(
			as(owner, (c) =>
				c.query("UPDATE events SET parent_id = $1 WHERE id = $2", [
					main,
					other,
				]),
			),
		),
		/permission denied/,
	);
	assert.match(
		await outcome(
			as(owner, (c) =>
				c.query(
					"INSERT INTO events (host_user_id, slug, title, parent_id) VALUES ($1, $2, 'Sneaky', $3)",
					[owner, `sneaky-${randomUUID()}`, main],
				),
			),
		),
		/permission denied/,
	);
});

test("moving in needs owner or admin on both; moving out, either side", {
	skip,
}, async () => {
	const owner = await person("Owner");
	const helper = await person("Helper");
	const org = await organization(owner);
	const main = await event(owner, { org });
	const lone = await event(owner, { org, publish: false });
	const helperEmail = (
		await pool.query("SELECT email FROM users WHERE id = $1", [helper])
	).rows[0].email;
	await pool.query(
		"INSERT INTO event_members (event_id, email, display_name, role, user_id, joined_at) VALUES ($1, $2, 'Helper', 'organizer', $3, now())",
		[main, helperEmail, helper],
	);
	assert.equal(
		await outcome(
			as(helper, (c) =>
				c.query("SELECT app.move_sub_event_in($1, $2)", [main, lone]),
			),
		),
		"sub-event: not yours",
	);
	await as(owner, (c) =>
		c.query("SELECT app.move_sub_event_in($1, $2)", [main, lone]),
	);
	assert.equal(
		await outcome(
			as(owner, (c) =>
				c.query("SELECT app.move_sub_event_in($1, $2)", [main, lone]),
			),
		),
		"sub-event: already in one",
	);
	// The organizer now manages it, through the main event.
	const manages = await as(helper, (c) =>
		c.query("SELECT app.manages_event($1) AS yes", [lone]),
	);
	assert.equal(manages.rows[0].yes, true);
	// An organizer can't take it out; the owner can, and it's written down.
	assert.equal(
		await outcome(
			as(helper, (c) => c.query("SELECT app.move_sub_event_out($1)", [lone])),
		),
		"sub-event: not yours",
	);
	await as(owner, (c) => c.query("SELECT app.move_sub_event_out($1)", [lone]));
	const after = await as(helper, (c) =>
		c.query("SELECT app.manages_event($1) AS yes", [lone]),
	);
	assert.equal(after.rows[0].yes, false);
	const audit = await pool.query(
		"SELECT action FROM audit_log WHERE event_id = $1 AND target_id = $2 ORDER BY id",
		[main, lone],
	);
	assert.deepEqual(
		audit.rows.map((r) => r.action),
		["sub_event.move_in", "sub_event.move_out"],
	);
});

test("a visitor learns an address's id and its family, ids only", {
	skip,
}, async () => {
	const owner = await person();
	const main = await event(owner, { publish: false });
	const a = await createSub(owner, main, "A");
	const b = await createSub(owner, main, "B");
	const alone = await event(owner);
	const { rows: slugs } = await pool.query<{ slug: string; id: string }>(
		"SELECT slug, id FROM events WHERE id = ANY($1)",
		[[main, a]],
	);
	const sorted = [main, a, b].sort();
	await as(null, async (c) => {
		// A draft's address still gives its id, for the cache's tags.
		for (const row of slugs) {
			const { rows } = await c.query<{ id: string | null }>(
				"SELECT app.event_id_at($1) AS id",
				[row.slug],
			);
			assert.equal(rows[0]?.id, row.id);
		}
		const none = await c.query<{ id: string | null }>(
			"SELECT app.event_id_at('no-such-event') AS id",
		);
		assert.equal(none.rows[0]?.id, null);
		// The same family from the main event and from a sub-event.
		for (const id of [main, a]) {
			const { rows } = await c.query<{ ids: string[] }>(
				"SELECT app.event_family($1::uuid) AS ids",
				[id],
			);
			assert.deepEqual(rows[0]?.ids, sorted);
		}
		const single = await c.query<{ ids: string[] }>(
			"SELECT app.event_family($1::uuid) AS ids",
			[alone],
		);
		assert.deepEqual(single.rows[0]?.ids, [alone]);
		// The drafts themselves stay hidden.
		const seen = await c.query("SELECT id FROM events WHERE id = ANY($1)", [
			[main, a, b],
		]);
		assert.equal(seen.rowCount, 0);
	});
	// A removed event's address gives nothing.
	await pool.query("UPDATE events SET removed_at = now() WHERE id = $1", [
		alone,
	]);
	const { rows: gone } = await pool.query<{ slug: string }>(
		"SELECT slug FROM events WHERE id = $1",
		[alone],
	);
	const after = await as(null, (c) =>
		c.query<{ id: string | null }>("SELECT app.event_id_at($1) AS id", [
			gone[0]?.slug,
		]),
	);
	assert.equal(after.rows[0]?.id, null);
});

test("a sub-event's ticket names its main event", { skip }, async () => {
	const owner = await person();
	const main = await event(owner, { title: "TRIBE 1.0" });
	const sub = await createSub(owner, main, "Hackathon");
	const ticket = await publish(sub);
	const guest = await person("Guest");
	const { rows: who } = await pool.query<{ email: string }>(
		"SELECT email FROM users WHERE id = $1",
		[guest],
	);
	const email = who[0]?.email ?? "";
	const { rows: fields } = await pool.query<{ id: string; core: string }>(
		"SELECT id, core FROM form_fields WHERE event_id = $1 AND core IS NOT NULL",
		[sub],
	);
	const answers = fields.map((r) => ({
		field_id: r.id,
		value: r.core === "email" ? email : "Guest",
		other_text: null,
	}));
	await as(guest, (c) =>
		c.query(
			"SELECT * FROM app.register_self($1, $2, 'Guest', $3, $4::jsonb, false, 1, NULL)",
			[sub, ticket, email, JSON.stringify(answers)],
		),
	);
	const mine = await as(guest, (c) =>
		c.query<{ id: string; event_title: string; part_of: string | null }>(
			"SELECT id, event_title, part_of FROM app.my_tickets()",
		),
	);
	assert.equal(mine.rows.length, 1);
	assert.equal(mine.rows[0]?.event_title, "Hackathon");
	assert.equal(mine.rows[0]?.part_of, "TRIBE 1.0");
	const view = await as(null, (c) =>
		c.query<{ v: { event: { partOf: string | null } } }>(
			"SELECT app.ticket_view($1::uuid, $2::uuid) AS v",
			[mine.rows[0]?.id, sub],
		),
	);
	assert.equal(view.rows[0]?.v.event.partOf, "TRIBE 1.0");
});

test("a main event's guests register in its public sub-events, unless it says so too", {
	skip,
}, async () => {
	const owner = await person();
	const main = await event(owner, { title: "TRIBE 1.0" });
	const mainTicket = await publish(main);
	const sub = await createSub(owner, main, "Hackathon");
	// No public sub-event yet: the main event registers as always.
	assert.equal(await outcome(registerVisitor(main, mainTicket)), "ok");
	const subTicket = await publish(sub);
	assert.match(
		await outcome(registerVisitor(main, mainTicket)),
		/registration: in sub-events/,
	);
	assert.equal(await outcome(registerVisitor(sub, subTicket)), "ok");

	const stranger = await person("Stranger");
	assert.match(
		await outcome(
			as(stranger, (c) =>
				c.query("SELECT app.set_main_registration($1, true)", [main]),
			),
		),
		/sub-event: not yours/,
	);
	assert.match(
		await outcome(
			as(owner, (c) =>
				c.query("SELECT app.set_main_registration($1, true)", [sub]),
			),
		),
		/sub-event: not yours/,
		"a sub-event has no such setting",
	);
	await as(owner, (c) =>
		c.query("SELECT app.set_main_registration($1, true)", [main]),
	);
	assert.equal(await outcome(registerVisitor(main, mainTicket)), "ok");
});

test("an event with guests keeps registering when its first sub-event arrives", {
	skip,
}, async () => {
	const owner = await person();
	const main = await event(owner);
	const mainTicket = await publish(main);
	await registerVisitor(main, mainTicket);
	const sub = await createSub(owner, main);
	await publish(sub);
	const { rows } = await pool.query<{ main_registration: boolean }>(
		"SELECT main_registration FROM events WHERE id = $1",
		[main],
	);
	assert.equal(rows[0]?.main_registration, true);
	assert.equal(await outcome(registerVisitor(main, mainTicket)), "ok");
});
