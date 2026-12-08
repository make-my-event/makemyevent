/**
 * How many free registrations one event can take a second, measured at the
 * database: the ceiling the event lock in app.register_self() sets, whatever
 * the web servers in front of it do.
 *
 * Each worker is one connection that registers again and again, each time in
 * one round trip (BEGIN, the visitor's role, register_self, COMMIT sent as
 * one simple query), so the lock is held only inside the database and the
 * distance to it adds waiting per worker, never lock time. Afterwards the
 * database's own clock (pg_stat_statements) says how long each call took
 * there.
 *
 * Never against production: it writes real registrations. It refuses any
 * database whose address does not name LOADTEST_DB_REF.
 *
 *   LOADTEST_DB_REF=<dev project ref> node quality/experiments/d-registration-lock.mjs \
 *     --env apps/web/.env.local --event <id> --ticket <id> \
 *     --name-field <id> --email-field <id> [--choice-field <id> --choice <option id>] \
 *     --workers 20 --seconds 30
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import pg from "pg";
import { poolOptions } from "../../packages/db/src/tls.ts";

const { values: a } = parseArgs({
	options: {
		env: { type: "string" },
		event: { type: "string" },
		ticket: { type: "string" },
		"name-field": { type: "string" },
		"email-field": { type: "string" },
		"choice-field": { type: "string" },
		choice: { type: "string" },
		workers: { type: "string", default: "20" },
		seconds: { type: "string", default: "30" },
	},
});

/** DATABASE_URL from the env file, read here and never printed. */
function databaseUrl() {
	if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
	if (!a.env) throw new Error("Give --env or DATABASE_URL.");
	for (const line of readFileSync(a.env, "utf8").split("\n")) {
		const m = /^\s*DATABASE_URL\s*=\s*(.*)$/.exec(line);
		if (m) return m[1].trim().replace(/^["']|["']$/g, "");
	}
	throw new Error("No DATABASE_URL in the env file.");
}

const url = databaseUrl();
const ref = process.env.LOADTEST_DB_REF;
if (!ref || !url.includes(ref)) {
	console.error(
		"Refused: set LOADTEST_DB_REF to the test project's ref; the database address must contain it.",
	);
	process.exit(2);
}
for (const k of ["event", "ticket", "name-field", "email-field"])
	if (!a[k]) throw new Error(`Give --${k}.`);

const WORKERS = Number(a.workers);
const SECONDS = Number(a.seconds);
const run = Date.now().toString(36);
const lit = pg.Client.prototype.escapeLiteral;

function oneRegistration(n) {
	const email = `lt-${run}-${n}@test.local`;
	const answers = [
		{ field_id: a["name-field"], value: `Load ${n}`, other_text: null },
		{ field_id: a["email-field"], value: email, other_text: null },
	];
	if (a["choice-field"] && a.choice)
		answers.push({
			field_id: a["choice-field"],
			value: a.choice,
			other_text: null,
		});
	return `BEGIN;
SET LOCAL ROLE app_user;
SELECT set_config('app.user_id', '', true), set_config('app.aal', '', true);
SELECT outcome FROM app.register_self(${lit(a.event)}::uuid, ${lit(a.ticket)}::uuid,
  ${lit(`Load ${n}`)}, ${lit(email)}, ${lit(JSON.stringify(answers))}::jsonb, false, 1, NULL::jsonb);
COMMIT;`;
}

async function statsFor(client) {
	const { rows } = await client.query(
		`SELECT coalesce(sum(calls),0)::bigint AS calls,
		        coalesce(sum(total_exec_time),0)::float AS total_ms,
		        coalesce(max(max_exec_time),0)::float AS max_ms
		   FROM pg_stat_statements WHERE query ILIKE '%app.register_self(%' AND query NOT ILIKE '%pg_stat_statements%'`,
	);
	return rows[0];
}

const latencies = [];
const outcomes = new Map();
let counter = 0;
const until = Date.now() + SECONDS * 1000;

async function worker() {
	const client = new pg.Client(poolOptions(url));
	await client.connect();
	try {
		while (Date.now() < until) {
			const n = ++counter;
			const started = performance.now();
			try {
				const results = await client.query(oneRegistration(n));
				const row = results.find(
					(r) => r.command === "SELECT" && r.rows[0]?.outcome,
				);
				const outcome = row?.rows[0]?.outcome ?? "none";
				outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + 1);
			} catch (error) {
				const key = `error: ${String(error.message).slice(0, 60)}`;
				outcomes.set(key, (outcomes.get(key) ?? 0) + 1);
				await client.query("ROLLBACK").catch(() => {});
			}
			latencies.push(performance.now() - started);
		}
	} finally {
		await client.end();
	}
}

const meter = new pg.Client(poolOptions(url));
await meter.connect();
let before = null;
try {
	before = await statsFor(meter);
} catch {
	console.log("pg_stat_statements not readable; database timings skipped.");
}

const t0 = performance.now();
await Promise.all(Array.from({ length: WORKERS }, worker));
const wall = (performance.now() - t0) / 1000;

const sorted = latencies.sort((x, y) => x - y);
const pct = (p) =>
	sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ??
	0;
const ok = outcomes.get("registered") ?? 0;
console.log(`workers ${WORKERS}, ${wall.toFixed(1)}s`);
console.log(`registered ${ok}  (${(ok / wall).toFixed(1)} a second)`);
console.log("outcomes", Object.fromEntries(outcomes));
console.log(
	`round trip ms: p50 ${pct(50).toFixed(0)}  p95 ${pct(95).toFixed(0)}  p99 ${pct(99).toFixed(0)}  max ${pct(100).toFixed(0)}`,
);
if (before) {
	const after = await statsFor(meter);
	const calls = Number(after.calls) - Number(before.calls);
	const ms = after.total_ms - before.total_ms;
	if (calls > 0)
		console.log(
			`inside the database: ${calls} calls, mean ${(ms / calls).toFixed(1)} ms each (lock wait included), max ${after.max_ms.toFixed(0)} ms`,
		);
}
await meter.end();
