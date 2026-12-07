"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { BUSINESS } from "@/lib/business";
import { asUser } from "@/lib/db";
import { limited } from "@/lib/rate-limit";
import { bringingPeopleIn } from "@/lib/require-user";
import { money, sendNotice } from "../../payouts/payout-mail";

export type WithdrawResult =
	| { ok: true }
	| { ok: false; message: string }
	| null;

/** What the database's refusals mean, in words. */
const REFUSALS: Record<string, string> = {
	"not allowed": "You can't withdraw from this event.",
	cancelled:
		"This event is cancelled. Withdrawals are held while guests are refunded.",
	"not yet": "Withdrawals for this event haven't opened yet.",
	open: "A withdrawal is already waiting. Cancel it first to ask again.",
	nothing: "There's nothing to withdraw.",
	"no details":
		"No payout details are saved. Add them beside the summary first.",
	"no billing": "Add billing details first: the PAN is needed to withdraw.",
	decided: "That withdrawal has already been decided.",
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

const KEY_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

/**
 * Asks to withdraw the event's whole balance to its payout details: its own
 * if set, otherwise its organization's or host's. The amount, the
 * destination and every rule are the database's (app.request_withdrawal);
 * this tells people. The key comes with the form, so pressing twice asks
 * once.
 */
export async function requestWithdrawal(
	target: { slug: string; eventId: string },
	_previous: WithdrawResult,
	form: FormData,
): Promise<WithdrawResult> {
	const page = `/dashboard/${encodeURIComponent(target.slug)}/finance`;
	const user = await bringingPeopleIn(page);
	const idempotency = text(form, "key");
	if (!KEY_PATTERN.test(idempotency))
		return { ok: false, message: "Reload the page and try again." };

	const slow = await limited("withdrawal.request", { user: user.id });
	if (slow) return { ok: false, message: slow.message };

	let done: {
		id: string;
		amount: bigint;
		hint: string;
		heldUntil: Date | null;
		title: string;
		to: string[];
	};
	try {
		done = await asUser(user, async (tx) => {
			const [made] = await tx.$queryRaw<{ id: string }[]>`
				SELECT app.request_withdrawal(${target.eventId}::uuid, ${idempotency},
					true, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL)::text AS id`;
			if (!made) throw new Error("withdraw: not allowed");
			const row = await tx.withdrawal.findUniqueOrThrow({
				where: { id: made.id },
				select: {
					amountMinor: true,
					destinationHint: true,
					heldUntil: true,
					event: { select: { title: true } },
				},
			});
			const [people] = await tx.$queryRaw<{ to: string[] | null }[]>`
				SELECT app.withdrawal_recipients(${made.id}::uuid) AS to`;
			return {
				id: made.id,
				amount: row.amountMinor,
				hint: row.destinationHint,
				heldUntil: row.heldUntil,
				title: row.event.title,
				to: people?.to ?? [],
			};
		});
	} catch (error) {
		const message = refusal(error);
		if (message) return { ok: false, message };
		throw error;
	}

	const held = done.heldUntil
		? `This is a new destination, so it's held until ${heldText(done.heldUntil)} before we send it. If no one on your team asked for this, cancel it on the Finance page now.`
		: "It goes to your saved payout details. We email you when it's sent.";
	// Sent once the page has its answer: a slow mail server never holds it.
	after(() =>
		Promise.all([
			sendNotice({
				to: done.to,
				subject: `Withdrawal of ${money(done.amount)} asked for ${done.title}`,
				lines: [
					`${user.email ?? "Someone on your team"} asked to withdraw ${money(done.amount)} from ${done.title} to ${done.hint}.`,
					held,
				],
				link: { label: "Open Finance", path: page },
				key: `withdrawal-request:${done.id}`,
			}),
			sendNotice({
				to: [BUSINESS.email],
				subject: `Withdrawal to pay: ${money(done.amount)}, ${done.title}`,
				lines: [
					`${money(done.amount)} from ${done.title} to ${done.hint}.`,
					done.heldUntil
						? `New destination: held until ${heldText(done.heldUntil)}.`
						: "To the saved payout details.",
				],
				link: { label: "Open withdrawals", path: "/admin/withdrawals" },
				key: `withdrawal-admin:${done.id}`,
			}),
		]),
	);

	revalidatePath(page);
	return { ok: true };
}

/** Cancels a withdrawal not yet paid. */
export async function cancelWithdrawal(
	target: { slug: string; withdrawalId: string },
	_previous: WithdrawResult,
	_form: FormData,
): Promise<WithdrawResult> {
	const page = `/dashboard/${encodeURIComponent(target.slug)}/finance`;
	const user = await bringingPeopleIn(page);
	const slow = await limited("withdrawal.request", { user: user.id });
	if (slow) return { ok: false, message: slow.message };
	try {
		await asUser(user, async (tx) => {
			await tx.$executeRaw`
				SELECT app.cancel_withdrawal(${target.withdrawalId}::uuid)`;
		});
	} catch (error) {
		const message = refusal(error);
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
