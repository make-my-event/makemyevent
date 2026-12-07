/**
 * Billing details: who MakeMyEvent's fee invoices are made out to, and the
 * PAN a withdrawal is recorded against. Checked here for shape; the PAN is
 * then encrypted by the web app, and screens show only its hint. The
 * database holds the same rules (billing_details' checks).
 *
 * Formats:
 *   GSTIN    2-digit state code, the PAN, an entity digit, Z, a check
 *            character (GST Council): 32ABCDE1234F1Z5
 *   PIN      6 digits, not starting with 0 (India Post)
 *   State    the two-digit GST state code
 */

import { PAN_PATTERN } from "./payouts.ts";

/** Indian states and union territories by GST state code, in name order. */
export const GST_STATES = [
	["35", "Andaman and Nicobar Islands"],
	["37", "Andhra Pradesh"],
	["12", "Arunachal Pradesh"],
	["18", "Assam"],
	["10", "Bihar"],
	["04", "Chandigarh"],
	["22", "Chhattisgarh"],
	["26", "Dadra and Nagar Haveli and Daman and Diu"],
	["07", "Delhi"],
	["30", "Goa"],
	["24", "Gujarat"],
	["06", "Haryana"],
	["02", "Himachal Pradesh"],
	["01", "Jammu and Kashmir"],
	["20", "Jharkhand"],
	["29", "Karnataka"],
	["32", "Kerala"],
	["38", "Ladakh"],
	["31", "Lakshadweep"],
	["23", "Madhya Pradesh"],
	["27", "Maharashtra"],
	["14", "Manipur"],
	["17", "Meghalaya"],
	["15", "Mizoram"],
	["13", "Nagaland"],
	["21", "Odisha"],
	["34", "Puducherry"],
	["03", "Punjab"],
	["08", "Rajasthan"],
	["11", "Sikkim"],
	["33", "Tamil Nadu"],
	["36", "Telangana"],
	["16", "Tripura"],
	["09", "Uttar Pradesh"],
	["05", "Uttarakhand"],
	["19", "West Bengal"],
] as const;

export type GstStateCode = (typeof GST_STATES)[number][0];

export function stateName(code: string): string | null {
	return GST_STATES.find(([c]) => c === code)?.[1] ?? null;
}

const GSTIN_PATTERN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const POSTCODE_PATTERN = /^[1-9][0-9]{5}$/;
const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** As sent from the form. */
export type BillingInput = {
	legalName: string;
	addressLine1: string;
	addressLine2: string;
	city: string;
	stateCode: string;
	postcode: string;
	gstin: string;
	pan: string;
	billingEmail: string;
};

export type BillingField = keyof BillingInput;

export type BillingDetailsValue = {
	legalName: string;
	addressLine1: string;
	addressLine2: string | null;
	city: string;
	stateCode: GstStateCode;
	postcode: string;
	gstin: string | null;
	pan: string;
	billingEmail: string;
};

const tidy = (text: string) => text.trim().replace(/\s+/g, " ");
const squeeze = (text: string) => text.replace(/[\s-]/g, "").toUpperCase();

export function readBillingDetails(
	input: BillingInput,
):
	| { ok: true; value: BillingDetailsValue }
	| { ok: false; field: BillingField; message: string } {
	const legalName = tidy(input.legalName);
	if (legalName.length < 1 || legalName.length > 160)
		return {
			ok: false,
			field: "legalName",
			message: "Enter the legal name the invoice is made out to.",
		};
	const addressLine1 = tidy(input.addressLine1);
	if (addressLine1.length < 1 || addressLine1.length > 200)
		return {
			ok: false,
			field: "addressLine1",
			message: "Enter the address: building and street.",
		};
	const line2 = tidy(input.addressLine2);
	if (line2.length > 200)
		return {
			ok: false,
			field: "addressLine2",
			message: "Keep the second line under 200 characters.",
		};
	const city = tidy(input.city);
	if (city.length < 1 || city.length > 100)
		return { ok: false, field: "city", message: "Enter the city or town." };
	const state = GST_STATES.find(([code]) => code === input.stateCode);
	if (!state)
		return { ok: false, field: "stateCode", message: "Choose the state." };
	const postcode = input.postcode.replace(/\s/g, "");
	if (!POSTCODE_PATTERN.test(postcode))
		return {
			ok: false,
			field: "postcode",
			message: "Enter the 6-digit PIN code.",
		};
	const pan = squeeze(input.pan);
	if (!PAN_PATTERN.test(pan))
		return {
			ok: false,
			field: "pan",
			message: "Enter the 10-character PAN, like ABCDE1234F.",
		};
	const gstinText = squeeze(input.gstin);
	if (gstinText) {
		if (!GSTIN_PATTERN.test(gstinText))
			return {
				ok: false,
				field: "gstin",
				message: "Enter the 15-character GSTIN, like 32ABCDE1234F1Z5.",
			};
		if (gstinText.slice(0, 2) !== state[0])
			return {
				ok: false,
				field: "gstin",
				message: `This GSTIN is registered outside ${state[1]}. Choose its state, or check the number.`,
			};
		if (gstinText.slice(2, 12) !== pan)
			return {
				ok: false,
				field: "gstin",
				message: "This GSTIN doesn't hold the PAN above. Check both.",
			};
	}
	const billingEmail = input.billingEmail.trim().toLowerCase();
	if (billingEmail.length > 254 || !EMAIL_PATTERN.test(billingEmail))
		return {
			ok: false,
			field: "billingEmail",
			message: "Enter the email invoices go to.",
		};
	return {
		ok: true,
		value: {
			legalName,
			addressLine1,
			addressLine2: line2 || null,
			city,
			stateCode: state[0],
			postcode,
			gstin: gstinText || null,
			pan,
			billingEmail,
		},
	};
}
