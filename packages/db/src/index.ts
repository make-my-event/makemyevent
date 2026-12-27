import { PrismaPg } from "@prisma/adapter-pg";
import { Prisma, PrismaClient } from "../generated/client/client";
import { poolOptions } from "./tls";

export { Prisma } from "../generated/client/client";
export type { PrismaClient };

/**
 * Every column this client knows, as one string: the same in each copy of
 * this module a bundler makes, and different once the client is regenerated
 * from a changed schema.
 */
export const SCHEMA_KEY: string = JSON.stringify(
	Object.entries(Prisma).filter(([name]) => name.endsWith("ScalarFieldEnum")),
);

/** A transaction handle, as passed to the callback of `asUser`. */
export type Tx = Prisma.TransactionClient;

/**
 * A client over one connection string, through the node-postgres driver.
 * Supabase connections are encrypted and verified (see ./tls).
 */
export function createClient(connectionString: string): PrismaClient {
	return new PrismaClient({
		adapter: new PrismaPg(poolOptions(connectionString)),
	});
}

/**
 * How long a transaction may take, in milliseconds. Prisma's own limits (2 s
 * to connect, 5 s to finish) are shorter than a cold server's first
 * connection or a big event's work can need.
 *
 * `app_login` carries the database's own limits: one statement may take 30 s,
 * and a transaction may wait 15 s between two. Work that needs longer needs
 * them changed first, in a migration.
 */
export type Limits = {
	/** Waiting for a connection: a cold server makes its first, with TLS. */
	maxWait: number;
	/** From BEGIN to COMMIT. */
	timeout: number;
};

/** For a page or a save: long enough never to bite, short enough to free a stuck connection. */
export const USUAL_LIMITS: Limits = { maxWait: 10_000, timeout: 10_000 };

/** For work over a whole guest list: an import or an export. */
export const BULK_LIMITS: Limits = { maxWait: 10_000, timeout: 50_000 };

/**
 * Who a transaction runs as. `aal` is "aal2" only for a session that has just
 * been confirmed to have passed a second step; the policies give an owner,
 * admin or organizer their role only then.
 */
export type Person = {
	id: string;
	aal: "aal1" | "aal2";
	/**
	 * The account has a verified authenticator: the database's own answer
	 * (app.session_state), never the browser's. With one, an owner, admin or
	 * organizer has their role only at aal2; without, at once
	 * (app.has_two_step, 20270106090000).
	 */
	hasAuthenticator: boolean;
};

/**
 * Runs `work` in one transaction as the signed-in person, under row-level
 * security.
 *
 * The connection's own login (`app_login`) holds no rights but to become
 * `app_user`, so a query outside this function is refused. Each transaction
 * takes that role and names the person and their level, for that
 * transaction only, so a pooled connection carries nothing to the next
 * request. `person` null is a visitor: the policies show them only what is
 * public.
 *
 * The transaction is one connection, which runs one query at a time: `work`
 * awaits its queries in turn, never `Promise.all` on `tx` (pg queues them
 * with a deprecation warning today, and pg 9 refuses them).
 *
 * `person` must come from a session the server has verified, never from the
 * request.
 */
export function asUser<T>(
	db: PrismaClient,
	person: Person | null,
	work: (tx: Tx) => Promise<T>,
	limits: Limits = USUAL_LIMITS,
): Promise<T> {
	return db.$transaction(async (tx) => {
		await tx.$executeRawUnsafe("SET LOCAL ROLE app_user");
		await tx.$queryRaw`
			SELECT set_config('app.user_id', ${person?.id ?? ""}, true),
			       set_config('app.aal', ${person?.aal ?? ""}, true),
			       set_config('app.has_authenticator',
			         ${person ? String(person.hasAuthenticator) : ""}, true)
		`;
		return work(tx);
	}, limits);
}

/**
 * Runs `work` in one transaction as `app_payments`: the role that may record
 * a Cashfree webhook and settle its order, and nothing else (paid_checkout
 * migration). Called by the webhook route, once the webhook's signature is
 * verified, to record it; and by the settling code (apps/web
 * lib/settle-order.ts) with what Cashfree's own API answered. Never with
 * anything a person sent: user traffic runs through `asUser`.
 */
export function asPayments<T>(
	db: PrismaClient,
	work: (tx: Tx) => Promise<T>,
	limits: Limits = USUAL_LIMITS,
): Promise<T> {
	return db.$transaction(async (tx) => {
		await tx.$executeRawUnsafe("SET LOCAL ROLE app_payments");
		return work(tx);
	}, limits);
}

/**
 * Runs `work` as the mail reports role: for recording a bounce or spam
 * report from Resend's webhook, once its signature has been checked
 * (20261219140000_mail_reports). It can only call app.record_mail_report.
 * No one is signed in, so the audit log records no actor.
 */
export function asMailReports<T>(
	db: PrismaClient,
	work: (tx: Tx) => Promise<T>,
	limits: Limits = USUAL_LIMITS,
): Promise<T> {
	return db.$transaction(async (tx) => {
		await tx.$executeRawUnsafe("SET LOCAL ROLE app_mail_reports");
		await tx.$queryRaw`SELECT set_config('app.user_id', '', true)`;
		return work(tx);
	}, limits);
}

/**
 * Runs `work` as the certificates role: for the job that issues and emails
 * certificates when their time comes (20261226090000_certificate_issues),
 * once QStash's signature has been checked. It reads what deciding and
 * printing need, and writes issued certificates; nothing else.
 */
export function asCertificates<T>(
	db: PrismaClient,
	work: (tx: Tx) => Promise<T>,
	limits: Limits = USUAL_LIMITS,
): Promise<T> {
	return db.$transaction(async (tx) => {
		await tx.$executeRawUnsafe("SET LOCAL ROLE app_certificates");
		await tx.$queryRaw`SELECT set_config('app.user_id', '', true)`;
		return work(tx);
	}, limits);
}

/**
 * Runs `work` as the event mail role: for the job that sends an event's
 * thank-you and sorry emails when their time comes
 * (20261228090000_post_event_emails), once QStash's signature has been
 * checked. It reads who was there and the words, and writes who got it;
 * nothing else.
 */
export function asEventMail<T>(
	db: PrismaClient,
	work: (tx: Tx) => Promise<T>,
	limits: Limits = USUAL_LIMITS,
): Promise<T> {
	return db.$transaction(async (tx) => {
		await tx.$executeRawUnsafe("SET LOCAL ROLE app_event_mail");
		await tx.$queryRaw`SELECT set_config('app.user_id', '', true)`;
		return work(tx);
	}, limits);
}

/**
 * Runs `work` as the retention role: for the nightly job that erases what
 * is kept too long (20261219110000_retention), once QStash's signature has
 * been checked. It can only call that migration's functions.
 */
export function asRetention<T>(
	db: PrismaClient,
	work: (tx: Tx) => Promise<T>,
	limits: Limits = USUAL_LIMITS,
): Promise<T> {
	return db.$transaction(async (tx) => {
		await tx.$executeRawUnsafe("SET LOCAL ROLE app_retention");
		return work(tx);
	}, limits);
}
