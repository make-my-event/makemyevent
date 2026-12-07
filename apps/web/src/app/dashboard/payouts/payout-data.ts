import "server-only";
import {
	destinationHint,
	destinationKey,
	type PayoutDestination,
	panHint,
} from "@makemyevent/core";
import type { Tx } from "@makemyevent/db";
import { encryptSecret, fingerprint } from "@/lib/payout-crypto";

/** Whose payout details: an organization's, a person's own, or one event's. */
export type PayoutScope =
	| { kind: "org"; orgId: string; handle: string }
	| { kind: "user"; userId: string }
	| { kind: "event"; eventId: string; slug: string };

/** What a screen may show of saved details: never a secret. */
export type SavedPayout = {
	method: "bank" | "upi";
	holderName: string;
	ifsc: string | null;
	destinationHint: string;
	updatedAt: Date;
	updatedBy: string | null;
};

/** Which row is a scope's own, for a query's where. */
export function ownerOf(scope: PayoutScope) {
	return scope.kind === "org"
		? { organizationId: scope.orgId }
		: scope.kind === "user"
			? { userId: scope.userId }
			: { eventId: scope.eventId };
}

export async function savedPayout(
	tx: Tx,
	scope: PayoutScope,
): Promise<SavedPayout | null> {
	const row = await tx.payoutDetails.findFirst({
		where: ownerOf(scope),
		select: {
			method: true,
			holderName: true,
			ifsc: true,
			destinationHint: true,
			updatedAt: true,
			editor: { select: { displayName: true, email: true } },
		},
	});
	if (!row) return null;
	return {
		method: row.method === "upi" ? "upi" : "bank",
		holderName: row.holderName,
		ifsc: row.ifsc,
		destinationHint: row.destinationHint,
		updatedAt: row.updatedAt,
		updatedBy: row.editor?.displayName || row.editor?.email || null,
	};
}

/** A destination ready to store: hints, ciphertext and fingerprint. */
export type SealedDestination = {
	method: "bank" | "upi";
	holderName: string;
	ifsc: string | null;
	hint: string;
	secret: string;
	fingerprint: string;
};

export function sealDestination(
	key: Buffer,
	destination: PayoutDestination,
): SealedDestination {
	return {
		method: destination.method,
		holderName: destination.holderName,
		ifsc: destination.method === "bank" ? destination.ifsc : null,
		hint: destinationHint(destination),
		secret: encryptSecret(
			key,
			"destination",
			destination.method === "bank"
				? destination.accountNumber
				: destination.upiId,
		),
		fingerprint: fingerprint(key, destinationKey(destination)),
	};
}

export function sealPan(key: Buffer, pan: string) {
	return { hint: panHint(pan), secret: encryptSecret(key, "pan", pan) };
}

/** Saved billing details as a screen may show them: the PAN's hint only. */
export type SavedBilling = {
	legalName: string;
	addressLine1: string;
	addressLine2: string | null;
	city: string;
	stateCode: string;
	postcode: string;
	gstin: string | null;
	panHint: string;
	billingEmail: string;
	updatedAt: Date;
	updatedBy: string | null;
};

export async function savedBilling(
	tx: Tx,
	scope: PayoutScope,
): Promise<SavedBilling | null> {
	const row = await tx.billingDetails.findFirst({
		where: ownerOf(scope),
		select: {
			legalName: true,
			addressLine1: true,
			addressLine2: true,
			city: true,
			stateCode: true,
			postcode: true,
			gstin: true,
			panHint: true,
			billingEmail: true,
			updatedAt: true,
			editor: { select: { displayName: true, email: true } },
		},
	});
	if (!row) return null;
	const { editor, ...rest } = row;
	return {
		...rest,
		updatedBy: editor?.displayName || editor?.email || null,
	};
}
