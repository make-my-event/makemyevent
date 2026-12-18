/**
 * What the database's withdrawal refusals mean, in words: shared by an
 * event's Finance page and its organization's.
 */
export const REFUSALS: Record<string, string> = {
	"not allowed": "You can't withdraw from this event.",
	cancelled:
		"This event is cancelled. Withdrawals are held while guests are refunded.",
	"not yet": "Withdrawals for this event haven't opened yet.",
	open: "A withdrawal is already waiting. Cancel it first to ask again.",
	nothing:
		"No balance in your wallet yet. Money still processing can be withdrawn once Cashfree pays it out to us.",
	"no details":
		"No payout details are saved. Add them beside the summary first.",
	"no billing": "Add billing details first: the PAN is needed to withdraw.",
	decided: "That withdrawal has already been decided.",
};

/** The refusal in words, or null for an error that isn't one. */
export function refusal(
	error: unknown,
	words: Record<string, string> = REFUSALS,
): string | null {
	const text = error instanceof Error ? error.message : String(error);
	const match = /withdraw: ([a-z ]+)/.exec(text);
	const reason = match?.[1] ?? "";
	return match ? (words[reason] ?? REFUSALS[reason] ?? null) : null;
}

/** A request's key, as the form sends it: pressing twice asks once. */
export const KEY_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
