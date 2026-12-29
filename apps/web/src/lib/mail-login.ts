import { lookup } from "node:dns/promises";
import { BlockList, isIPv4 } from "node:net";
import type { MailPort } from "@makemyevent/core";
import { decryptSecret, encryptSecret, payoutKey } from "./payout-crypto.ts";

/**
 * The parts of Custom mail that need no connection: the login sealed and
 * opened, and which addresses a mail server may never be at. Kept apart
 * from mail-server.ts so they can be tested on their own.
 */

export type MailLogin = {
	host: string;
	port: MailPort;
	username: string;
	password: string;
};

const SEALED_VERSION = 1;

export function sealLogin(master: Buffer, login: MailLogin): string {
	return encryptSecret(
		master,
		"smtp",
		JSON.stringify({ v: SEALED_VERSION, ...login }),
	);
}

/**
 * The saved password, when a form left it empty and still names the server
 * and username it was typed for; otherwise nothing, and it must be typed
 * again. Checking a login sends the password to the named server, so a
 * saved one never goes to a different server or account.
 */
export function savedPassword(
	previous: MailLogin | null,
	next: Pick<MailLogin, "host" | "port" | "username">,
): string | undefined {
	if (!previous) return undefined;
	const same =
		previous.host.toLowerCase() === next.host.toLowerCase() &&
		previous.port === next.port &&
		previous.username === next.username;
	return same ? previous.password : undefined;
}

/** The login, or null for anything this key didn't seal as one. */
export function openLogin(master: Buffer, sealed: string): MailLogin | null {
	const text = decryptSecret(master, "smtp", sealed);
	if (!text) return null;
	try {
		const value = JSON.parse(text) as Partial<MailLogin> & { v?: number };
		if (
			value.v !== SEALED_VERSION ||
			typeof value.host !== "string" ||
			typeof value.username !== "string" ||
			typeof value.password !== "string" ||
			(value.port !== 465 && value.port !== 587 && value.port !== 2525)
		)
			return null;
		return {
			host: value.host,
			port: value.port,
			username: value.username,
			password: value.password,
		};
	} catch {
		return null;
	}
}

export { payoutKey as mailKey };

/** Addresses no organization's mail server may be at. */
const reserved = new BlockList();
for (const [net, bits] of [
	["0.0.0.0", 8],
	["10.0.0.0", 8],
	["100.64.0.0", 10],
	["127.0.0.0", 8],
	["169.254.0.0", 16],
	["172.16.0.0", 12],
	["192.0.0.0", 24],
	["192.0.2.0", 24],
	["192.88.99.0", 24],
	["192.168.0.0", 16],
	["198.18.0.0", 15],
	["198.51.100.0", 24],
	["203.0.113.0", 24],
	["224.0.0.0", 4],
	["240.0.0.0", 4],
] as const)
	reserved.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [
	["::", 128],
	["::1", 128],
	["64:ff9b::", 96],
	["64:ff9b:1::", 48],
	["100::", 64],
	["2001::", 23],
	["2001:db8::", 32],
	["2002::", 16],
	["fc00::", 7],
	["fe80::", 10],
	["ff00::", 8],
] as const)
	reserved.addSubnet(net, bits, "ipv6");

export function isReserved(address: string): boolean {
	if (isIPv4(address)) return reserved.check(address, "ipv4");
	// An IPv4 address written as IPv6 (::ffff:10.0.0.1) is judged as IPv4.
	const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
	if (mapped?.[1]) return reserved.check(mapped[1], "ipv4");
	return reserved.check(address, "ipv6");
}

export type Reach =
	| { ok: true; address: string }
	| { ok: false; message: string };

/**
 * The address to connect to for `host`. Refused when any address the name
 * gives is reserved: a name that answers with both is not one to trust.
 */
export async function reach(
	host: string,
	resolve: typeof lookup = lookup,
): Promise<Reach> {
	let found: { address: string }[];
	try {
		found = await resolve(host, { all: true, verbatim: true });
	} catch {
		return { ok: false, message: `No mail server was found at ${host}.` };
	}
	if (found.length === 0)
		return { ok: false, message: `No mail server was found at ${host}.` };
	if (found.some((a) => isReserved(a.address)))
		return {
			ok: false,
			message: `${host} points inside a private network. Use your provider’s public server name.`,
		};
	const first = found.find((a) => isIPv4(a.address)) ?? found[0];
	return { ok: true, address: (first as { address: string }).address };
}

/** The organization's name as a From name: one line, no quotes or brackets. */
export function fromName(name: string): string {
	return name
		.replace(/[\r\n"<>]/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 80);
}
