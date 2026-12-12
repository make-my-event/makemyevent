"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { BUSINESS } from "@/lib/business";
import { asUser } from "@/lib/db";
import { limited } from "@/lib/rate-limit";
import { bringingPeopleIn, sensitiveAction } from "@/lib/require-user";
import {
	KEY_PATTERN,
	refusal,
} from "@/app/dashboard/[event]/finance/withdraw-refusals";
import type { WithdrawResult } from "@/app/dashboard/[event]/finance/withdraw-actions";
import { money, sendNotice } from "@/app/dashboard/payouts/payout-mail";

/** The organization's refusals, where its words differ from an event's. */
const ORG_REFUSALS: Record<string, string> = {
	"not allowed":
		"Only the organization's owner and admins can withdraw, with two-step sign-in.",
	open: "Everything ready is already asked for. We email you once it's sent.",
	nothing: "Nothing is ready to withdraw yet.",
	"no details": "Add payout details first: where the money goes.",
	decided: "That withdrawal has already been sent or cancelled.",
};

function financePath(handle: string): string {
	return `/dashboard/organizations/${encodeURIComponent(handle)}/finance`;
}

/**
 * Withdraws everything ready across the organization's events with one
 * press: one request per event, in one batch (app.request_org_withdrawal).
 * Which events, how much and where to are the database's; this tells
 * people, once for the batch. The key comes with the form, so pressing
 * twice asks once.
 */
export async function requestOrgWithdrawal(
	target: { orgId: string; handle: string },
	_previous: WithdrawResult,
	form: FormData,
): Promise<WithdrawResult> {
	const page = financePath(target.handle);
	const user = await sensitiveAction(page);
	const key = form.get("key");
	if (typeof key !== "string" || !KEY_PATTERN.test(key))
		return { ok: false, message: "Reload the page and try again." };

	const slow = await limited("withdrawal.request", { user: user.id });
	if (slow) return { ok: false, message: slow.message };

	let done: {
		batch: string;
		org: string;
		amount: bigint;
		events: number;
		hints: string[];
		heldUntil: Date | null;
		to: string[];
	};
	try {
		done = await asUser(user, async (tx) => {
			const [made] = await tx.$queryRaw<{ batch: string | null }[]>`
				SELECT app.request_org_withdrawal(${target.orgId}::uuid, ${key})::text AS batch`;
			if (!made?.batch) throw new Error("withdraw: not allowed");
			const rows = await tx.withdrawal.findMany({
				where: { batchId: made.batch, status: "requested" },
				select: { amountMinor: true, destinationHint: true, heldUntil: true },
			});
			const people = await tx.$queryRaw<{ to: string[] | null }[]>`
				SELECT app.batch_recipients(${made.batch}::uuid) AS to`;
			const org = await tx.organization.findUniqueOrThrow({
				where: { id: target.orgId },
				select: { name: true },
			});
			const held = rows
				.map((r) => r.heldUntil)
				.filter((at): at is Date => at !== null && at.getTime() > Date.now())
				.sort((a, b) => b.getTime() - a.getTime());
			return {
				batch: made.batch,
				org: org.name,
				amount: rows.reduce((n, r) => n + r.amountMinor, 0n),
				events: rows.length,
				hints: [...new Set(rows.map((r) => r.destinationHint))],
				heldUntil: held[0] ?? null,
				to: people[0]?.to ?? [],
			};
		});
	} catch (error) {
		const message = refusal(error, ORG_REFUSALS);
		if (message) return { ok: false, message };
		throw error;
	}

	const from = `${done.events} ${done.events === 1 ? "event" : "events"} of ${done.org}`;
	const to = done.hints.join(", ");
	const held = done.heldUntil
		? `Part of it goes to a new destination, so it's held until ${heldText(done.heldUntil)} before we send it. If no one on your team asked for this, cancel it on the Finance page now.`
		: "It goes to your saved payout details. We email you when it's sent.";
	// Sent once the page has its answer: a slow mail server never holds it.
	after(() =>
		Promise.all([
			sendNotice({
				to: done.to,
				subject: `Withdrawal of ${money(done.amount)} asked for ${done.org}`,
				lines: [
					`${user.email ?? "Someone on your team"} asked to withdraw ${money(done.amount)} from ${from} to ${to}.`,
					held,
				],
				link: { label: "Open Finance", path: page },
				key: `withdrawal-batch-request:${done.batch}`,
			}),
			sendNotice({
				to: [BUSINESS.email],
				subject: `Withdrawal to pay: ${money(done.amount)}, ${done.org}`,
				lines: [
					`${money(done.amount)} from ${from} to ${to}, in one batch.`,
					done.heldUntil
						? `New destination: held until ${heldText(done.heldUntil)}.`
						: "To the saved payout details.",
				],
				link: { label: "Open withdrawals", path: "/admin/withdrawals" },
				key: `withdrawal-batch-admin:${done.batch}`,
			}),
		]),
	);

	revalidatePath(page);
	return { ok: true };
}

/**
 * Cancels what is not yet sent: a whole press's batch, or one request made
 * from an event's own page.
 */
export async function cancelOrgWithdrawal(
	target: { handle: string } & (
		| { batchId: string; withdrawalId?: never }
		| { withdrawalId: string; batchId?: never }
	),
	_previous: WithdrawResult,
	_form: FormData,
): Promise<WithdrawResult> {
	const page = financePath(target.handle);
	const user = await bringingPeopleIn(page);
	const slow = await limited("withdrawal.request", { user: user.id });
	if (slow) return { ok: false, message: slow.message };
	try {
		await asUser(user, async (tx) => {
			if (target.batchId)
				await tx.$executeRaw`
					SELECT app.cancel_withdrawal_batch(${target.batchId}::uuid)`;
			else
				await tx.$executeRaw`
					SELECT app.cancel_withdrawal(${target.withdrawalId}::uuid)`;
		});
	} catch (error) {
		const message = refusal(error, ORG_REFUSALS);
		if (message) return { ok: false, message };
		throw error;
	}
	revalidatePath(page);
	return { ok: true };
}

function heldText(at: Date): string {
	return new Intl.DateTimeFormat("en-IN", {
		timeZone: "Asia/Kolkata",
		dateStyle: "medium",
		timeStyle: "short",
	}).format(at);
}
