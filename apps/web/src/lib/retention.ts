import "server-only";
import { createClient } from "@supabase/supabase-js";
import { asRetention } from "./db";
import { sendEmail } from "./email";
import { env } from "./env";
import { removeFormFiles } from "./form-files";
import { deleteSignIn } from "./supabase/admin";
import {
	accountStep,
	type AuthUser,
	ERASE_AFTER_MS,
	lastSeen,
} from "./retention-steps";
import { escapeHtml } from "./text";

/**
 * The nightly retention job (20261219110000_retention), run by
 * app/api/retention/run when QStash calls it. India's DPDP Rules, 2025:
 * accounts unused for three years are erased, after a warning email at
 * least 48 hours before; events' guest data three years after they end;
 * paid orders' names and contacts eight years after payment. And files
 * guests sent that nothing holds any more (20270118090000_form_upload_cleanup).
 *
 * "Unused" is Supabase's last sign-in. Sessions last 30 days at most
 * (session-limits.ts), so anyone still using the site signs in at least
 * monthly and this is never more than a month behind.
 */

/** Stops starting new work after this, inside the route's time limit. */
const BUDGET_MS = 40_000;
const BATCH = 100;

export type RetentionReport = {
	warned: number;
	cleared: number;
	erased: number;
	blocked: number;
	events: number;
	orders: number;
	/** Loose uploads let go, and files removed from storage. */
	uploads: number;
	files: number;
	unfinished: boolean;
};

function admin() {
	const key = process.env.SUPABASE_SECRET_KEY;
	if (!key) throw new Error("SUPABASE_SECRET_KEY is not set.");
	return createClient(env.supabaseUrl, key, {
		auth: { persistSession: false, autoRefreshToken: false },
	}).auth.admin;
}

async function* everyone(): AsyncGenerator<AuthUser> {
	const auth = admin();
	for (let page = 1; ; page++) {
		const { data, error } = await auth.listUsers({ page, perPage: 1000 });
		if (error) throw new Error(`Listing sign-ins failed: ${error.message}`);
		for (const user of data.users) yield user as AuthUser;
		if (data.users.length < 1000) return;
	}
}

async function sendWarning(
	userId: string,
	to: string,
	erasesOn: Date,
): Promise<void> {
	const date = new Intl.DateTimeFormat("en-IN", {
		dateStyle: "long",
		timeZone: "Asia/Kolkata",
	}).format(erasesOn);
	const subject = "Your MakeMyEvent account will be deleted";
	const body = `You haven’t signed in to MakeMyEvent for almost three years. We delete accounts that aren’t used, as India’s data protection rules ask. Sign in before ${date} to keep yours. Otherwise it will be deleted with your registrations; paid orders are kept for tax records.`;
	const link = `${env.appUrl.replace(/\/$/, "")}/signin`;
	const e = escapeHtml;
	// Inline, in the colours of design-spec.md: email clients read no stylesheet.
	const html = `<!doctype html>
<html lang="en"><body style="margin:0;padding:24px 12px;background:#F7F6F2;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1B1A18">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:440px;background:#FEFDFC;border:1px solid #DAD6CC;border-radius:18px"><tr><td style="padding:24px">
<h1 style="margin:0 0 8px;font-size:22px;line-height:1.25">${e(subject)}</h1>
<p style="margin:0 0 16px;font-size:15px;line-height:1.5">${e(body)}</p>
<p style="margin:0"><a href="${e(link)}" style="font-size:15px;color:#1B1A18">Sign in to keep your account</a></p>
</td></tr></table>
</td></tr></table>
</body></html>`;
	const result = await sendEmail({
		to,
		subject,
		html,
		text: `${body}\n\nSign in: ${link}`,
		// One warning per account and deadline, however often this is retried.
		idempotencyKey: `retention-warn-${userId}-${erasesOn.getTime()}`,
	});
	if (!result.ok) throw new Error(`warning email: ${result.message}`);
}

export async function runRetention(): Promise<RetentionReport> {
	const started = Date.now();
	const late = () => Date.now() - started > BUDGET_MS;
	const report: RetentionReport = {
		warned: 0,
		cleared: 0,
		erased: 0,
		blocked: 0,
		events: 0,
		orders: 0,
		uploads: 0,
		files: 0,
		unfinished: false,
	};

	const warned = new Set(
		await asRetention(async (tx) =>
			(
				await tx.$queryRaw<{ id: string }[]>`
					SELECT w AS id FROM app.retention_warned() w`
			).map((row) => row.id),
		),
	);

	for await (const user of everyone()) {
		if (late()) {
			report.unfinished = true;
			break;
		}
		const seen = lastSeen(user);
		const step = accountStep(Date.now() - seen);
		if (step === "keep") {
			if (warned.has(user.id)) {
				await asRetention(
					(tx) => tx.$executeRaw`SELECT app.retention_clear(${user.id}::uuid)`,
				);
				report.cleared++;
			}
			continue;
		}
		if (!user.email) continue;
		if (step === "warn" || !warned.has(user.id)) {
			// The email is sent inside the transaction: if it fails, the
			// warning is not noted, and tomorrow tries again.
			const email = user.email;
			const sent = await asRetention(async (tx) => {
				const [row] = await tx.$queryRaw<{ noted: boolean }[]>`
					SELECT app.retention_warn(${user.id}::uuid, ${email}) AS noted`;
				if (!row?.noted) return false;
				await sendWarning(user.id, email, new Date(seen + ERASE_AFTER_MS));
				return true;
			});
			if (sent) report.warned++;
			continue;
		}
		const outcome = await asRetention(async (tx) => {
			const [row] = await tx.$queryRaw<{ outcome: string }[]>`
				SELECT app.retention_erase(${user.id}::uuid) AS outcome`;
			if (row?.outcome === "erased") await deleteSignIn(user.id);
			return row?.outcome ?? "gone";
		});
		if (outcome === "erased") report.erased++;
		else if (outcome.startsWith("blocked")) {
			report.blocked++;
			console.warn(
				JSON.stringify({ event: "retention.blocked", user: user.id, outcome }),
			);
		}
	}

	while (!late()) {
		const done = await asRetention(async (tx) => {
			const [row] = await tx.$queryRaw<{ n: number }[]>`
				SELECT app.retention_erase_events(${BATCH}::integer) AS n`;
			return Number(row?.n ?? 0);
		});
		report.events += done;
		if (done < BATCH) break;
	}
	while (!late()) {
		const done = await asRetention(async (tx) => {
			const [row] = await tx.$queryRaw<{ n: number }[]>`
				SELECT app.retention_erase_orders(${BATCH * 10}::integer) AS n`;
			return Number(row?.n ?? 0);
		});
		report.orders += done;
		if (done < BATCH * 10) break;
	}
	while (!late()) {
		const done = await asRetention(async (tx) => {
			const [row] = await tx.$queryRaw<{ n: number }[]>`
				SELECT app.retention_loose_uploads(${BATCH * 10}::integer) AS n`;
			return Number(row?.n ?? 0);
		});
		report.uploads += done;
		if (done < BATCH * 10) break;
	}
	// The files themselves, once their rows are gone. A path leaves the
	// list only after storage removed it, so a failure retries tomorrow.
	while (!late()) {
		const paths = await asRetention(async (tx) =>
			(
				await tx.$queryRaw<{ path: string }[]>`
					SELECT t AS path FROM app.retention_trash(${BATCH * 10}::integer) t`
			).map((row) => row.path),
		);
		if (paths.length === 0) break;
		await removeFormFiles(paths);
		await asRetention(
			(tx) => tx.$executeRaw`SELECT app.retention_trash_done(${paths}::text[])`,
		);
		report.files += paths.length;
		if (paths.length < BATCH * 10) break;
	}
	if (late()) report.unfinished = true;
	return report;
}
