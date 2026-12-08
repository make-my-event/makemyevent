"use server";

import {
	type BillingField,
	type PayoutField,
	readBillingDetails,
	readDestination,
} from "@makemyevent/core";
import type { Tx } from "@makemyevent/db";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { asUser } from "@/lib/db";
import { payoutKey } from "@/lib/payout-crypto";
import { limited } from "@/lib/rate-limit";
import { bringingPeopleIn } from "@/lib/require-user";
import { sealDestination, sealPan, type PayoutScope } from "./payout-data";
import { sendNotice } from "./payout-mail";

export type PayoutSaveResult =
	| { ok: true; at: number }
	| { ok: false; field?: PayoutField; message: string }
	| null;

const PAYOUTS_NOT_SET_UP =
	"Payouts aren't set up on this site yet. Try again later.";

function text(form: FormData, name: string): string {
	const value = form.get(name);
	return typeof value === "string" ? value : "";
}

function pageOf(scope: PayoutScope): string {
	switch (scope.kind) {
		case "org":
			return `/dashboard/organizations/${encodeURIComponent(scope.handle)}/finance`;
		case "event":
			return `/dashboard/${encodeURIComponent(scope.slug)}/finance`;
		default:
			return "/account/payouts";
	}
}

const REFUSED: Record<PayoutScope["kind"], string> = {
	org: "Only the organization's owner and admins can change where its money goes.",
	user: "Those aren't your payout details.",
	event: "Only those who manage this event's money can change where it goes.",
};

/** Who to tell of a change, and the name it's for. */
async function noticeFor(
	tx: Tx,
	scope: PayoutScope,
	actorEmail: string | null,
): Promise<{ to: string[]; name: string | null }> {
	const withActor = (emails: (string | null | undefined)[]) =>
		[...emails, actorEmail].filter((e): e is string => !!e);
	if (scope.kind === "user") return { to: withActor([]), name: null };
	if (scope.kind === "event") {
		const [row] = await tx.$queryRaw<{ to: string[] | null }[]>`
			SELECT app.event_payout_contacts(${scope.eventId}::uuid) AS to`;
		const event = await tx.event.findUnique({
			where: { id: scope.eventId },
			select: { title: true },
		});
		return { to: withActor(row?.to ?? []), name: event?.title ?? null };
	}
	const org = await tx.organization.findUnique({
		where: { id: scope.orgId },
		select: { name: true, owner: { select: { email: true } } },
	});
	return { to: withActor([org?.owner.email]), name: org?.name ?? null };
}

/**
 * Saves where money goes: an organization's or a person's default, or one
 * event's own, which wins over the default for that event. The account
 * number, UPI ID and PAN are encrypted here, before they leave the server;
 * the database keeps who may write them (with both sign-in steps), stamps
 * the change and logs it. The owner is emailed every time: a changed
 * destination is how money gets misdirected.
 */
export async function savePayoutDetails(
	scope: PayoutScope,
	_previous: PayoutSaveResult,
	form: FormData,
): Promise<PayoutSaveResult> {
	const page = pageOf(scope);
	const user = await bringingPeopleIn(page);
	const key = payoutKey();
	if (!key) return { ok: false, message: PAYOUTS_NOT_SET_UP };

	const read = readDestination({
		method: text(form, "method"),
		holderName: text(form, "holderName"),
		accountNumber: text(form, "accountNumber"),
		confirmAccountNumber: text(form, "confirmAccountNumber"),
		ifsc: text(form, "ifsc"),
		upiId: text(form, "upiId"),
	});
	if (!read.ok) return { ok: false, field: read.field, message: read.message };

	const slow = await limited("payout.save", { user: user.id });
	if (slow) return { ok: false, message: slow.message };

	if (scope.kind === "user" && scope.userId !== user.id)
		return { ok: false, message: REFUSED.user };
	const destination = sealDestination(key, read.value);
	const owner = scope.kind === "org" ? scope.orgId : null;
	const person = scope.kind === "user" ? user.id : null;
	const event = scope.kind === "event" ? scope.eventId : null;

	const saved = await asUser(user, async (tx) => {
		const [allowed] = await tx.$queryRaw<{ ok: boolean }[]>`
			SELECT app.edits_payouts(${owner}::uuid, ${person}::uuid, ${event}::uuid) AS ok`;
		if (!allowed?.ok) return null;
		// Raw writes: Prisma would read every column back, the secrets too,
		// which no one may read.
		const changed = await tx.$executeRaw`
			UPDATE payout_details SET
				method = ${destination.method}, holder_name = ${destination.holderName},
				ifsc = ${destination.ifsc}, destination_hint = ${destination.hint},
				destination_secret = ${destination.secret},
				destination_fingerprint = ${destination.fingerprint}
			WHERE organization_id IS NOT DISTINCT FROM ${owner}::uuid
			  AND user_id IS NOT DISTINCT FROM ${person}::uuid
			  AND event_id IS NOT DISTINCT FROM ${event}::uuid`;
		if (changed === 0)
			await tx.$executeRaw`
				INSERT INTO payout_details (organization_id, user_id, event_id, method,
					holder_name, ifsc, destination_hint, destination_secret,
					destination_fingerprint)
				VALUES (${owner}::uuid, ${person}::uuid, ${event}::uuid,
					${destination.method}, ${destination.holderName}, ${destination.ifsc},
					${destination.hint}, ${destination.secret}, ${destination.fingerprint})`;
		return noticeFor(tx, scope, user.email ?? null);
	});
	if (!saved) return { ok: false, message: REFUSED[scope.kind] };

	const where =
		destination.method === "bank"
			? `bank account ${destination.hint} (${destination.ifsc})`
			: `UPI ID ${destination.hint}`;
	const whose =
		scope.kind === "event"
			? `withdrawals from ${saved.name ?? "an event"}`
			: `${saved.name ? `${saved.name}'s` : "your"} payouts`;
	// Sent once the page has its answer: a slow mail server never holds it.
	after(() =>
		sendNotice({
			to: saved.to,
			subject: saved.name
				? `Payout details changed for ${saved.name}`
				: "Your payout details changed",
			lines: [
				`${user.email ?? "Someone on your team"} set ${whose} to go to ${where}.`,
				"If this wasn't expected, change them back and tell us at once by replying to this email.",
			],
			link: { label: "Review payout details", path: page },
			key: `payout-details:${destination.fingerprint}:${Date.now()}`,
		}),
	);

	revalidatePath(page);
	return { ok: true, at: Date.now() };
}

/**
 * Removes an event's own payout details: its withdrawals go to the
 * organization's (or the host's) again. The database logs it.
 */
export async function resetEventPayout(
	target: { eventId: string; slug: string },
	_previous: PayoutSaveResult,
	_form: FormData,
): Promise<PayoutSaveResult> {
	const scope = { kind: "event", ...target } as const;
	const page = pageOf(scope);
	const user = await bringingPeopleIn(page);
	const slow = await limited("payout.save", { user: user.id });
	if (slow) return { ok: false, message: slow.message };

	const done = await asUser(user, async (tx) => {
		const [allowed] = await tx.$queryRaw<{ ok: boolean }[]>`
			SELECT app.edits_payouts(NULL, NULL, ${target.eventId}::uuid) AS ok`;
		if (!allowed?.ok) return null;
		await tx.$executeRaw`
			DELETE FROM payout_details WHERE event_id = ${target.eventId}::uuid`;
		return noticeFor(tx, scope, user.email ?? null);
	});
	if (!done) return { ok: false, message: REFUSED.event };

	after(() =>
		sendNotice({
			to: done.to,
			subject: `Payout details changed for ${done.name ?? "your event"}`,
			lines: [
				`${user.email ?? "Someone on your team"} set withdrawals from ${done.name ?? "an event"} to go to the default payout details again.`,
				"If this wasn't expected, tell us at once by replying to this email.",
			],
			link: { label: "Review payout details", path: page },
			key: `payout-details-reset:${target.eventId}:${Date.now()}`,
		}),
	);

	revalidatePath(page);
	return { ok: true, at: Date.now() };
}

export type BillingSaveResult =
	| { ok: true; at: number }
	| { ok: false; field?: BillingField; message: string }
	| null;

/**
 * Saves billing details: who MakeMyEvent's fee invoices are made out to,
 * and the PAN withdrawals are recorded against. The same people and scopes
 * as payout details; the PAN is encrypted here.
 */
export async function saveBillingDetails(
	scope: PayoutScope,
	_previous: BillingSaveResult,
	form: FormData,
): Promise<BillingSaveResult> {
	const page = pageOf(scope);
	const user = await bringingPeopleIn(page);
	const key = payoutKey();
	if (!key) return { ok: false, message: PAYOUTS_NOT_SET_UP };

	const read = readBillingDetails({
		legalName: text(form, "legalName"),
		addressLine1: text(form, "addressLine1"),
		addressLine2: text(form, "addressLine2"),
		city: text(form, "city"),
		stateCode: text(form, "stateCode"),
		postcode: text(form, "postcode"),
		gstin: text(form, "gstin"),
		pan: text(form, "pan"),
		billingEmail: text(form, "billingEmail"),
	});
	if (!read.ok) return { ok: false, field: read.field, message: read.message };

	const slow = await limited("payout.save", { user: user.id });
	if (slow) return { ok: false, message: slow.message };

	if (scope.kind === "user" && scope.userId !== user.id)
		return { ok: false, message: REFUSED.user };
	const b = read.value;
	const pan = sealPan(key, b.pan);
	const owner = scope.kind === "org" ? scope.orgId : null;
	const person = scope.kind === "user" ? user.id : null;
	const event = scope.kind === "event" ? scope.eventId : null;

	const saved = await asUser(user, async (tx) => {
		const [allowed] = await tx.$queryRaw<{ ok: boolean }[]>`
			SELECT app.edits_payouts(${owner}::uuid, ${person}::uuid, ${event}::uuid) AS ok`;
		if (!allowed?.ok) return null;
		// Raw writes: Prisma would read the PAN's ciphertext back.
		const changed = await tx.$executeRaw`
			UPDATE billing_details SET
				legal_name = ${b.legalName}, address_line1 = ${b.addressLine1},
				address_line2 = ${b.addressLine2}, city = ${b.city},
				state_code = ${b.stateCode}, postcode = ${b.postcode},
				gstin = ${b.gstin}, pan_hint = ${pan.hint}, pan_secret = ${pan.secret},
				billing_email = ${b.billingEmail}
			WHERE organization_id IS NOT DISTINCT FROM ${owner}::uuid
			  AND user_id IS NOT DISTINCT FROM ${person}::uuid
			  AND event_id IS NOT DISTINCT FROM ${event}::uuid`;
		if (changed === 0)
			await tx.$executeRaw`
				INSERT INTO billing_details (organization_id, user_id, event_id,
					legal_name, address_line1, address_line2, city, state_code,
					postcode, gstin, pan_hint, pan_secret, billing_email)
				VALUES (${owner}::uuid, ${person}::uuid, ${event}::uuid,
					${b.legalName}, ${b.addressLine1}, ${b.addressLine2}, ${b.city},
					${b.stateCode}, ${b.postcode}, ${b.gstin}, ${pan.hint},
					${pan.secret}, ${b.billingEmail})`;
		return noticeFor(tx, scope, user.email ?? null);
	});
	if (!saved) return { ok: false, message: REFUSED[scope.kind] };

	const whose =
		scope.kind === "event"
			? `invoices and withdrawals for ${saved.name ?? "an event"}`
			: `${saved.name ? `${saved.name}'s` : "your"} invoices and withdrawals`;
	after(() =>
		sendNotice({
			to: saved.to,
			subject: saved.name
				? `Billing details changed for ${saved.name}`
				: "Your billing details changed",
			lines: [
				`${user.email ?? "Someone on your team"} set ${whose} to be in the name of ${b.legalName}, PAN ${pan.hint}.`,
				"If this wasn't expected, change them back and tell us at once by replying to this email.",
			],
			link: { label: "Review billing details", path: page },
			key: `billing-details:${pan.hint}:${Date.now()}`,
		}),
	);

	revalidatePath(page);
	return { ok: true, at: Date.now() };
}

/** Removes an event's own billing details: it goes back to the default. */
export async function resetEventBilling(
	target: { eventId: string; slug: string },
	_previous: BillingSaveResult,
	_form: FormData,
): Promise<BillingSaveResult> {
	const scope = { kind: "event", ...target } as const;
	const page = pageOf(scope);
	const user = await bringingPeopleIn(page);
	const slow = await limited("payout.save", { user: user.id });
	if (slow) return { ok: false, message: slow.message };

	const done = await asUser(user, async (tx) => {
		const [allowed] = await tx.$queryRaw<{ ok: boolean }[]>`
			SELECT app.edits_payouts(NULL, NULL, ${target.eventId}::uuid) AS ok`;
		if (!allowed?.ok) return null;
		await tx.$executeRaw`
			DELETE FROM billing_details WHERE event_id = ${target.eventId}::uuid`;
		return noticeFor(tx, scope, user.email ?? null);
	});
	if (!done) return { ok: false, message: REFUSED.event };

	after(() =>
		sendNotice({
			to: done.to,
			subject: `Billing details changed for ${done.name ?? "your event"}`,
			lines: [
				`${user.email ?? "Someone on your team"} set ${done.name ?? "an event"} to use the default billing details again.`,
				"If this wasn't expected, tell us at once by replying to this email.",
			],
			link: { label: "Review billing details", path: page },
			key: `billing-details-reset:${target.eventId}:${Date.now()}`,
		}),
	);

	revalidatePath(page);
	return { ok: true, at: Date.now() };
}
