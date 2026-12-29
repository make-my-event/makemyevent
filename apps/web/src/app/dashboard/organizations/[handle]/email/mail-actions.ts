"use server";

import { type MailServerField, readMailServer } from "@makemyevent/core";
import { revalidatePath } from "next/cache";
import { asUser } from "@/lib/db";
import { clearMailFailure } from "@/lib/event-email";
import {
	checkLogin,
	fromName,
	type MailLogin,
	mailKey,
	openLogin,
	savedPassword,
	sealLogin,
	sendThrough,
} from "@/lib/mail-server";
import { limited } from "@/lib/rate-limit";
import { bringingPeopleIn } from "@/lib/require-user";
import { orgSettings, settingsPath } from "../load-org";

export type MailSaveResult =
	| null
	| { ok: true; on: boolean }
	| {
			ok: false;
			field?: MailServerField;
			message: string;
			/** What was typed, put back in the form: never the password. */
			values?: TypedMail;
	  };

export type TypedMail = {
	host: string;
	port: string;
	username: string;
	fromAddress: string;
};

export type MailTestResult =
	| null
	| { ok: true; to: string }
	| { ok: false; message: string };

const NOT_SET_UP =
	"Custom mail isn’t set up on this site yet. It needs PAYOUT_ENCRYPTION_KEY.";
const REFUSED =
	"Only the organization’s owner and admins can change its mail settings.";

const text = (form: FormData, name: string) => {
	const value = form.get(name);
	return typeof value === "string" ? value : "";
};

/** The organization, for its owner or an admin with both sign-in steps. */
async function manager(handle: string) {
	const { org, role } = await orgSettings(handle);
	const user = await bringingPeopleIn(settingsPath(handle, "email"));
	return role === "owner" || role === "admin" ? { org, user } : null;
}

async function savedLogin(
	user: Awaited<ReturnType<typeof bringingPeopleIn>>,
	orgId: string,
) {
	const rows = await asUser(
		user,
		(tx) => tx.$queryRaw<
			{ sealed: string; org_name: string; from_address: string }[]
		>`
			SELECT m.sealed, o.name AS org_name, m.from_address
			  FROM org_mail_servers m JOIN organizations o ON o.id = m.organization_id
			 WHERE m.organization_id = ${orgId}::uuid`,
	);
	return rows[0] ?? null;
}

/**
 * Saves the organization's mail server, or with the switch off, deletes it
 * and its login. Nothing is saved until the server has taken the login: a
 * typo found later would be guests' emails going the long way round.
 */
export async function saveMailServer(
	handle: string,
	_previous: MailSaveResult,
	form: FormData,
): Promise<MailSaveResult> {
	const result = await save(handle, form);
	if (result && !result.ok)
		return {
			...result,
			values: {
				host: text(form, "host"),
				port: text(form, "port"),
				username: text(form, "username"),
				fromAddress: text(form, "fromAddress"),
			},
		};
	return result;
}

async function save(handle: string, form: FormData): Promise<MailSaveResult> {
	const found = await manager(handle);
	if (!found) return { ok: false, message: REFUSED };
	const { org, user } = found;

	if (form.get("enabled") !== "on") {
		await asUser(
			user,
			(tx) =>
				tx.$executeRaw`DELETE FROM org_mail_servers WHERE organization_id = ${org.id}::uuid`,
		);
		await clearMailFailure(org.id);
		revalidatePath(settingsPath(handle, "email"));
		return { ok: true, on: false };
	}

	const master = mailKey();
	if (!master) return { ok: false, message: NOT_SET_UP };
	const saved = await savedLogin(user, org.id);
	const read = readMailServer(
		{
			host: text(form, "host"),
			port: text(form, "port"),
			username: text(form, "username"),
			password: text(form, "password"),
			fromAddress: text(form, "fromAddress"),
		},
		saved !== null,
	);
	if (!read.ok) return read;
	// A saved password is reused only for the server and username it was
	// typed for (savedPassword); an admin who never saw it can't send it on.
	const previous = saved ? openLogin(master, saved.sealed) : null;
	const password = read.value.password || savedPassword(previous, read.value);
	if (!password)
		return {
			ok: false,
			field: "password",
			message: previous
				? "Enter the password again: the server or username changed."
				: "Enter the password again.",
		};

	const slow = await limited("mail.server_save", { user: user.id });
	if (slow) return { ok: false, message: slow.message };

	const login: MailLogin = {
		host: read.value.host,
		port: read.value.port,
		username: read.value.username,
		password,
	};
	const check = await checkLogin(login);
	if (!check.ok) return { ok: false, message: check.message };

	const sealed = sealLogin(master, login);
	const { host, port, username, fromAddress } = read.value;
	const written = await asUser(user, async (tx) => {
		// Raw writes: Prisma would read the row back, which needs nothing here.
		const changed = await tx.$executeRaw`
			UPDATE org_mail_servers SET host = ${host}, port = ${port},
				username = ${username}, from_address = ${fromAddress}, sealed = ${sealed}
			WHERE organization_id = ${org.id}::uuid`;
		if (changed === 0)
			await tx.$executeRaw`
				INSERT INTO org_mail_servers (organization_id, host, port, username,
					from_address, sealed)
				VALUES (${org.id}::uuid, ${host}, ${port}, ${username}, ${fromAddress},
					${sealed})`;
		return true;
	}).catch((error: unknown) => {
		console.error(
			JSON.stringify({
				event: "mail_server.save_failed",
				message: error instanceof Error ? error.message : String(error),
			}),
		);
		return false;
	});
	if (!written)
		return { ok: false, message: "It couldn’t be saved. Try again." };
	await clearMailFailure(org.id);
	revalidatePath(settingsPath(handle, "email"));
	return { ok: true, on: true };
}

/** A test email through the saved server, to the person asking. */
export async function sendTestMail(
	handle: string,
	_previous: MailTestResult,
): Promise<MailTestResult> {
	const found = await manager(handle);
	if (!found) return { ok: false, message: REFUSED };
	const { org, user } = found;
	const to = user.email;
	if (!to) return { ok: false, message: "Your account has no email address." };
	const master = mailKey();
	if (!master) return { ok: false, message: NOT_SET_UP };
	const saved = await savedLogin(user, org.id);
	if (!saved) return { ok: false, message: "Turn on custom mail first." };
	const login = openLogin(master, saved.sealed);
	if (!login)
		return {
			ok: false,
			message:
				"The saved login can’t be read any more. Enter the password again.",
		};
	const slow = await limited("mail.server_test", { user: user.id, email: to });
	if (slow) return { ok: false, message: slow.message };

	const name = fromName(saved.org_name);
	const sent = await sendThrough(login, {
		from: { name, address: saved.from_address },
		to,
		subject: `Test email from ${name}`,
		text: `This is a test from MakeMyEvent. Emails to ${name}'s guests now come from ${saved.from_address}, sent through ${login.host}.`,
		html: `<p style="font-family:Arial,sans-serif;font-size:15px;color:#1B1A18">This is a test from MakeMyEvent. Emails to ${escapeHtml(name)}'s guests now come from ${escapeHtml(saved.from_address)}, sent through ${escapeHtml(login.host)}.</p>`,
	});
	if (!sent.ok) return { ok: false, message: sent.message };
	return { ok: true, to };
}

function escapeHtml(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
}
