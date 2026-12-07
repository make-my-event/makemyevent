import "server-only";
import { stateName } from "@makemyevent/core";
import type { SavedBillingView } from "./billing-form";
import type { SavedBilling, SavedPayout } from "./payout-data";
import type { SavedPayoutView } from "./payout-form";

const day = new Intl.DateTimeFormat("en-IN", {
	dateStyle: "medium",
	timeZone: "Asia/Kolkata",
});

/** Saved details for the browser: the date in words, who changed them. */
export function savedView(saved: SavedPayout | null): SavedPayoutView | null {
	if (!saved) return null;
	return {
		method: saved.method,
		holderName: saved.holderName,
		ifsc: saved.ifsc,
		destinationHint: saved.destinationHint,
		changed: saved.updatedBy
			? `${day.format(saved.updatedAt)} by ${saved.updatedBy}`
			: day.format(saved.updatedAt),
	};
}

/** Saved billing details for the browser: state by name, date in words. */
export function billingView(
	saved: SavedBilling | null,
): SavedBillingView | null {
	if (!saved) return null;
	return {
		legalName: saved.legalName,
		addressLine1: saved.addressLine1,
		addressLine2: saved.addressLine2,
		city: saved.city,
		stateCode: saved.stateCode,
		stateName: stateName(saved.stateCode) ?? saved.stateCode,
		postcode: saved.postcode,
		gstin: saved.gstin,
		panHint: saved.panHint,
		billingEmail: saved.billingEmail,
		changed: saved.updatedBy
			? `${day.format(saved.updatedAt)} by ${saved.updatedBy}`
			: day.format(saved.updatedAt),
	};
}
