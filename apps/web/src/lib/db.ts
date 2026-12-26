import "server-only";
import {
	asCertificates as runAsCertificates,
	asEventMail as runAsEventMail,
	asMailReports as runAsMailReports,
	asPayments as runAsPayments,
	asRetention as runAsRetention,
	asUser as runAsUser,
	createClient,
	type Limits,
	type Person,
	type PrismaClient,
	SCHEMA_KEY,
	type Tx,
} from "@makemyevent/db";
import { logStep } from "./timing";

/**
 * The database, for server code only.
 *
 * One client per server process, on globalThis: Next.js loads this module
 * several times in one process (pages, server actions and routes each get
 * their own copy, in production too), and in development again on every
 * edit. They must share one pool, and one copy must never close the pool
 * another is using.
 *
 * The client is replaced only when the schema it was made from changed,
 * which happens in development, when the Prisma client is regenerated under
 * a running server. The old one is closed later, once what it was running
 * has finished.
 */
const globalForDb = globalThis as unknown as {
	database?: { client: PrismaClient; schema: string };
};

/** Longer than any transaction may run. */
const RETIRE_MS = 60_000;

function database(): PrismaClient {
	const held = globalForDb.database;
	if (held?.schema === SCHEMA_KEY) return held.client;
	const url = process.env.DATABASE_URL;
	if (!url) throw new Error("DATABASE_URL is not set");
	const client = createClient(url);
	globalForDb.database = { client, schema: SCHEMA_KEY };
	if (held) setTimeout(() => void held.client.$disconnect(), RETIRE_MS).unref();
	warmUp(client);
	return client;
}

/**
 * Gets a new client ready before anyone needs it.
 *
 * A client's first query of any kind is slow: Prisma readies its query
 * engine and opens an encrypted connection, about 0.6 s on production
 * (measured), most of it processing. Done on the first page's own query, it
 * came after the sign-in check, one after the other. Started here, when the
 * server first loads this module, it runs while that check waits on the
 * network, and the page's query finds the client ready and a connection open.
 *
 * `select 1` reads nothing: no table, no row, under no one's identity.
 */
function warmUp(client: PrismaClient): void {
	const startedAt = performance.now();
	const cpu = process.cpuUsage();
	client.$queryRaw`select 1`.then(
		() => void logStep("db.warmUp", startedAt, {}, cpu),
		// The page's own query will open its connection and report the fault.
		() => {},
	);
}

// Not while the app is being built (no database is needed then), and not
// where there is no connection string to warm.
if (
	process.env.NEXT_PHASE !== "phase-production-build" &&
	process.env.DATABASE_URL
)
	database();

/**
 * Runs `work` as this person, under row-level security. The caller passes who
 * getCurrentUser answered with, whose level has been verified too, never
 * anything the browser sent.
 */
export function asUser<T>(
	person: Person,
	work: (tx: Tx) => Promise<T>,
	limits?: Limits,
): Promise<T> {
	const startedAt = performance.now();
	const cpu = process.cpuUsage();
	let began = startedAt;
	let worked = startedAt;
	return runAsUser(
		database(),
		person,
		async (tx) => {
			began = performance.now();
			try {
				return await work(tx);
			} finally {
				worked = performance.now();
			}
		},
		limits,
	).finally(() => {
		// open: a connection, BEGIN and the role; work: the queries and the
		// code between them; commit: the rest.
		void logStep(
			"db.asUser",
			startedAt,
			{
				open: began - startedAt,
				work: worked - began,
				commit: performance.now() - worked,
			},
			cpu,
		);
	});
}

/**
 * Runs `work` as a visitor: no one signed in, so the policies show only what
 * is public. For pages anyone may open, such as a guest's ticket from its
 * signed link, which reads through its own narrow function.
 */
export function asVisitor<T>(
	work: (tx: Tx) => Promise<T>,
	limits?: Limits,
): Promise<T> {
	return runAsUser(database(), null, work, limits);
}

/**
 * Runs `work` as the payments role: for recording a verified Cashfree
 * webhook, and for settling an order with what Cashfree's own API answered
 * (lib/settle-order.ts). Nothing a visitor or a signed-in person sends is
 * ever written through it.
 */
export function asPayments<T>(
	work: (tx: Tx) => Promise<T>,
	limits?: Limits,
): Promise<T> {
	return runAsPayments(database(), work, limits);
}

/**
 * Runs `work` as the retention role, for the nightly retention job alone
 * (app/api/retention/run), after QStash's signature has been checked.
 */
export function asRetention<T>(
	work: (tx: Tx) => Promise<T>,
	limits?: Limits,
): Promise<T> {
	return runAsRetention(database(), work, limits);
}

/**
 * Runs `work` as the mail reports role, for Resend's bounce and spam
 * webhook alone (app/api/webhooks/resend), after its signature has been
 * checked.
 */
export function asMailReports<T>(
	work: (tx: Tx) => Promise<T>,
	limits?: Limits,
): Promise<T> {
	return runAsMailReports(database(), work, limits);
}

/**
 * Runs `work` as the certificates role, for the certificate sending job
 * alone (app/api/certificates/run), after QStash's signature has been
 * checked.
 */
export function asCertificates<T>(
	work: (tx: Tx) => Promise<T>,
	limits?: Limits,
): Promise<T> {
	return runAsCertificates(database(), work, limits);
}

/**
 * Runs `work` as the event mail role, for the thank-you and sorry email job
 * alone (app/api/event-mail/run), after QStash's signature has been checked.
 */
export function asEventMail<T>(
	work: (tx: Tx) => Promise<T>,
	limits?: Limits,
): Promise<T> {
	return runAsEventMail(database(), work, limits);
}
