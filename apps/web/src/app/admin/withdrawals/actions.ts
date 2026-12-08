"use server";

import { readUtr } from "@makemyevent/core";
import type { Tx } from "@makemyevent/db";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { asUser } from "@/lib/db";
import { decryptSecret, payoutKey } from "@/lib/payout-crypto";
import { limited } from "@/lib/rate-limit";
import { bringingPeopleIn } from "@/lib/require-user";
import { money, sendNotice } from "../../dashboard/payouts/payout-mail";

const HERE = "/admin/withdrawals";

export type AdminResult = { ok: true } | { ok: false; message: string } | null;
export type RevealResult =
	| { ok: true; destination: string; pan: string | null }
	| { ok: false; message: string }
	| null;

const REFUSALS: Record<string, string> = {
	"not allowed": "Only a platform admin can do this.",
	"not found": "That withdrawal is gone.",
	decided: "That withdrawal has already been decided.",
	held: "It's still held. Wait until the hold ends.",
};

function refusal(error: unknown): string | null {
	const text = error instanceof Error ? error.message : String(error);
	const match = /withdraw: ([a-z ]+)/.exec(text);
	return match ? (REFUSALS[match[1] ?? ""] ?? null) : null;
}

function text(form: FormData, name: string): string {
	const value = form.get(name);
	return typeof value === "string" ? value : "";
}

/**
 * Shows the full account number or UPI ID, and the PAN, to send the money.
 * The database checks the admin and logs every reveal.
 */
export async function revealWithdrawal(
	id: string,
	_previous: RevealResult,
	_form: FormData,
): Promise<RevealResult> {
	const user = await bringingPeopleIn(HERE);
	const slow = await limited("withdrawal.admin", { user: user.id });
	if (slow) return { ok: false, message: slow.message };
	const key = payoutKey();
	if (!key) return { ok: false, message: "PAYOUT_ENCRYPTION_KEY isn't set." };
	try {
		const [row] = await asUser(
			user,
			(tx) => tx.$queryRaw<
				{ destination_secret: string; pan_secret: string | null }[]
			>`SELECT destination_secret, pan_secret
				FROM app.reveal_withdrawal(${id}::uuid)`,
		);
		if (!row) return { ok: false, message: "That withdrawal is gone." };
		const destination = decryptSecret(
			key,
			"destination",
			row.destination_secret,
		);
		const pan = row.pan_secret
			? decryptSecret(key, "pan", row.pan_secret)
			: null;
		if (!destination)
			return {
				ok: false,
				message: "It can't be read with this key. Was the key changed?",
			};
		return { ok: true, destination, pan };
	} catch (error) {
		const message = refusal(error);
		if (message) return { ok: false, message };
		throw error;
	}
}

type Decided = { amount: bigint; hint: string; title: string; to: string[] };

async function decide(
	id: string,
	run: (tx: Tx) => Promise<unknown>,
): Promise<{ ok: true; done: Decided } | { ok: false; message: string }> {
	const user = await bringingPeopleIn(HERE);
	const slow = await limited("withdrawal.admin", { user: user.id });
	if (slow) return { ok: false, message: slow.message };
	try {
		const done = await asUser(user, async (tx) => {
			await run(tx);
			const [row] = await tx.$queryRaw<
				{
					amount_minor: bigint;
					destination_hint: string;
					event_title: string;
				}[]
			>`SELECT amount_minor, destination_hint, event_title
				FROM app.admin_withdrawals() WHERE id = ${id}::uuid`;
			const [people] = await tx.$queryRaw<{ to: string[] | null }[]>`
				SELECT app.withdrawal_recipients(${id}::uuid) AS to`;
			return {
				amount: row?.amount_minor ?? 0n,
				hint: row?.destination_hint ?? "",
				title: row?.event_title ?? "your event",
				to: people?.to ?? [],
			};
		});
		return { ok: true, done };
	} catch (error) {
		const message = refusal(error);
		if (message) return { ok: false, message };
		throw error;
	}
}

/** Marks a withdrawal sent, with the bank's reference, and tells the organizer. */
export async function payWithdrawal(
	target: { id: string; slug: string },
	_previous: AdminResult,
	form: FormData,
): Promise<AdminResult> {
	const utr = readUtr(text(form, "utr"));
	if (!utr)
		return {
			ok: false,
			message: "Enter the bank reference (UTR): 6 to 35 letters and digits.",
		};
	const result = await decide(
		target.id,
		(tx) =>
			tx.$executeRaw`SELECT app.pay_withdrawal(${target.id}::uuid, ${utr})`,
	);
	if (!result.ok) return result;
	const { done } = result;
	after(() =>
		sendNotice({
			to: done.to,
			subject: `${money(done.amount)} sent for ${done.title}`,
			lines: [
				`We sent ${money(done.amount)} from ${done.title} to ${done.hint}.`,
				`Bank reference (UTR): ${utr}.`,
			],
			link: {
				label: "Open Finance",
				path: `/dashboard/${encodeURIComponent(target.slug)}/finance`,
			},
			key: `withdrawal-paid:${target.id}`,
		}),
	);
	revalidatePath(HERE);
	return { ok: true };
}

/** Turns a withdrawal down, with the reason the organizer reads. */
export async function rejectWithdrawal(
	target: { id: string; slug: string },
	_previous: AdminResult,
	form: FormData,
): Promise<AdminResult> {
	const reason = text(form, "reason").trim().replace(/\s+/g, " ");
	if (reason.length < 1 || reason.length > 500)
		return {
			ok: false,
			message: "Say why, in up to 500 characters. The organizer reads it.",
		};
	const result = await decide(
		target.id,
		(tx) =>
			tx.$executeRaw`SELECT app.reject_withdrawal(${target.id}::uuid, ${reason})`,
	);
	if (!result.ok) return result;
	const { done } = result;
	after(() =>
		sendNotice({
			to: done.to,
			subject: `Withdrawal not sent for ${done.title}`,
			lines: [
				`We didn't send the withdrawal of ${money(done.amount)} from ${done.title} to ${done.hint}.`,
				`Why: ${reason}`,
				"The balance stays yours. Fix what's needed and ask again from the Finance page.",
			],
			link: {
				label: "Open Finance",
				path: `/dashboard/${encodeURIComponent(target.slug)}/finance`,
			},
			key: `withdrawal-rejected:${target.id}`,
		}),
	);
	revalidatePath(HERE);
	return { ok: true };
}

type BatchDone = {
	amount: bigint;
	events: number;
	hint: string;
	org: string;
	handle: string;
	to: string[];
};

/**
 * Decides every request still waiting in one press's batch at once: one
 * transfer, one reference. All or nothing (app.pay_withdrawal_batch,
 * app.reject_withdrawal_batch).
 */
async function decideBatch(
	batchId: string,
	run: (tx: Tx) => Promise<unknown>,
): Promise<{ ok: true; done: BatchDone } | { ok: false; message: string }> {
	const user = await bringingPeopleIn(HERE);
	const slow = await limited("withdrawal.admin", { user: user.id });
	if (slow) return { ok: false, message: slow.message };
	try {
		const done = await asUser(user, async (tx) => {
			// What is waiting, read before it's decided: that is what the
			// email reports.
			const waiting = await tx.$queryRaw<
				{ amount_minor: bigint; destination_hint: string }[]
			>`SELECT amount_minor, destination_hint FROM app.admin_withdrawals()
				WHERE batch_id = ${batchId}::uuid AND status = 'requested'`;
			await run(tx);
			const [batch, [people]] = await Promise.all([
				tx.withdrawalBatch.findUnique({
					where: { id: batchId },
					select: { organization: { select: { name: true, handle: true } } },
				}),
				tx.$queryRaw<{ to: string[] | null }[]>`
					SELECT app.batch_recipients(${batchId}::uuid) AS to`,
			]);
			return {
				amount: waiting.reduce((n, w) => n + w.amount_minor, 0n),
				events: waiting.length,
				hint: [...new Set(waiting.map((w) => w.destination_hint))].join(", "),
				org: batch?.organization.name ?? "your organization",
				handle: batch?.organization.handle ?? "",
				to: people?.to ?? [],
			};
		});
		return { ok: true, done };
	} catch (error) {
		const message = refusal(error);
		if (message) return { ok: false, message };
		throw error;
	}
}

function orgFinancePath(handle: string): string {
	return handle
		? `/dashboard/organizations/${encodeURIComponent(handle)}/finance`
		: "/dashboard";
}

/** Marks a whole batch sent in one transfer, with its bank reference. */
export async function payWithdrawalBatch(
	batchId: string,
	_previous: AdminResult,
	form: FormData,
): Promise<AdminResult> {
	const utr = readUtr(text(form, "utr"));
	if (!utr)
		return {
			ok: false,
			message: "Enter the bank reference (UTR): 6 to 35 letters and digits.",
		};
	const result = await decideBatch(
		batchId,
		(tx) =>
			tx.$executeRaw`SELECT app.pay_withdrawal_batch(${batchId}::uuid, ${utr})`,
	);
	if (!result.ok) return result;
	const { done } = result;
	after(() =>
		sendNotice({
			to: done.to,
			subject: `${money(done.amount)} sent for ${done.org}`,
			lines: [
				`We sent ${money(done.amount)} from ${done.events} ${done.events === 1 ? "event" : "events"} of ${done.org} to ${done.hint}.`,
				`Bank reference (UTR): ${utr}.`,
			],
			link: { label: "Open Finance", path: orgFinancePath(done.handle) },
			key: `withdrawal-batch-paid:${batchId}`,
		}),
	);
	revalidatePath(HERE);
	return { ok: true };
}

/** Turns a whole batch down, with the reason the organizer reads. */
export async function rejectWithdrawalBatch(
	batchId: string,
	_previous: AdminResult,
	form: FormData,
): Promise<AdminResult> {
	const reason = text(form, "reason").trim().replace(/\s+/g, " ");
	if (reason.length < 1 || reason.length > 500)
		return {
			ok: false,
			message: "Say why, in up to 500 characters. The organizer reads it.",
		};
	const result = await decideBatch(
		batchId,
		(tx) =>
			tx.$executeRaw`SELECT app.reject_withdrawal_batch(${batchId}::uuid, ${reason})`,
	);
	if (!result.ok) return result;
	const { done } = result;
	after(() =>
		sendNotice({
			to: done.to,
			subject: `Withdrawal not sent for ${done.org}`,
			lines: [
				`We didn't send the withdrawal of ${money(done.amount)} from ${done.org} to ${done.hint}.`,
				`Why: ${reason}`,
				"The balance stays yours. Fix what's needed and ask again from the Finance page.",
			],
			link: { label: "Open Finance", path: orgFinancePath(done.handle) },
			key: `withdrawal-batch-rejected:${batchId}`,
		}),
	);
	revalidatePath(HERE);
	return { ok: true };
}
