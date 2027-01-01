"use client";

import { type BillingField, GST_STATES } from "@makemyevent/core";
import { useActionState, useEffect, useId, useRef, useState } from "react";
import { ErrorIcon } from "@/components/error-icon";
import type { BillingSaveResult } from "./payout-actions";
import styles from "./payouts.module.css";
import { Select } from "@/components/ui/select";

/** Saved billing details as a screen may show them; PAN as a hint. */
export type SavedBillingView = {
	legalName: string;
	addressLine1: string;
	addressLine2: string | null;
	city: string;
	stateCode: string;
	stateName: string;
	postcode: string;
	gstin: string | null;
	panHint: string;
	billingEmail: string;
	changed: string;
};

type Action = (
	state: BillingSaveResult,
	form: FormData,
) => Promise<BillingSaveResult>;

/**
 * Who MakeMyEvent's fee invoices are made out to: the saved details, with
 * Change; or, with none saved yet, the form. The PAN is never sent back
 * once saved, so changing asks for it again.
 */
export function BillingDetails({
	saved,
	action,
	lead,
	told = "the owner",
}: {
	saved: SavedBillingView | null;
	action: Action;
	lead: string;
	told?: string;
}) {
	const [editing, setEditing] = useState(saved === null);
	const [state, formAction, pending] = useActionState(action, null);
	const [justSaved, setJustSaved] = useState(false);

	useEffect(() => {
		if (state?.ok) {
			setEditing(false);
			setJustSaved(true);
		}
	}, [state]);

	return (
		<section className={styles.card} aria-labelledby="billing-title">
			<div className={styles.cardHead}>
				<h2 className={styles.title} id="billing-title">
					Billing details
				</h2>
				{saved && !editing ? (
					<button
						type="button"
						className={styles.secondary}
						onClick={() => {
							setEditing(true);
							setJustSaved(false);
						}}
					>
						Change
					</button>
				) : null}
			</div>
			<p className={styles.lead}>{lead}</p>
			{editing ? (
				<BillingForm
					formAction={formAction}
					pending={pending}
					state={state}
					saved={saved}
					onCancel={saved ? () => setEditing(false) : null}
				/>
			) : saved ? (
				<>
					<SavedBilling saved={saved} />
					{justSaved ? (
						<p className={styles.saved} role="status">
							Saved. We’ve emailed {told} about the change.
						</p>
					) : null}
				</>
			) : null}
		</section>
	);
}

export function SavedBilling({ saved }: { saved: SavedBillingView }) {
	return (
		<dl className={styles.details}>
			<dt>Legal name</dt>
			<dd>{saved.legalName}</dd>
			<dt>Address</dt>
			<dd>
				{saved.addressLine1}
				{saved.addressLine2 ? `, ${saved.addressLine2}` : ""}, {saved.city},{" "}
				{saved.stateName} {saved.postcode}
			</dd>
			<dt>GSTIN</dt>
			<dd className={saved.gstin ? styles.mono : undefined}>
				{saved.gstin ?? "Not registered"}
			</dd>
			<dt>PAN</dt>
			<dd className={styles.mono}>{saved.panHint}</dd>
			<dt>Invoices to</dt>
			<dd>{saved.billingEmail}</dd>
			<dt>Last changed</dt>
			<dd>{saved.changed}</dd>
		</dl>
	);
}

/** The billing form. Fills from saved details, except the PAN. */
export function BillingForm({
	formAction,
	pending,
	state,
	saved,
	onCancel,
	submitLabel = "Save billing details",
}: {
	formAction: (form: FormData) => void;
	pending: boolean;
	state: BillingSaveResult;
	saved: SavedBillingView | null;
	onCancel: (() => void) | null;
	submitLabel?: string;
}) {
	const id = useId();
	const ref = useRef<HTMLFormElement>(null);
	const failed = state && !state.ok ? state : null;
	useEffect(() => {
		if (!failed?.field) return;
		ref.current
			?.querySelector<HTMLElement>(`[name="${failed.field}"]`)
			?.focus();
	}, [failed]);

	const error = (field: BillingField) =>
		failed?.field === field ? failed.message : undefined;
	const describe = (field: BillingField, help?: boolean) =>
		[
			help ? `${id}${field}-help` : "",
			error(field) ? `${id}${field}-error` : "",
		]
			.filter(Boolean)
			.join(" ") || undefined;
	const after = (field: BillingField, help?: string) => (
		<>
			{help ? (
				<p className={styles.help} id={`${id}${field}-help`}>
					{help}
				</p>
			) : null}
			{error(field) ? (
				<p className={styles.fieldError} id={`${id}${field}-error`}>
					<ErrorIcon />
					{error(field)}
				</p>
			) : null}
		</>
	);
	const input = (
		field: BillingField,
		label: string,
		props: React.InputHTMLAttributes<HTMLInputElement>,
		help?: string,
	) => (
		<div className={styles.field}>
			<label className={styles.label} htmlFor={`${id}${field}`}>
				{label}
			</label>
			<input
				id={`${id}${field}`}
				name={field}
				className={styles.input}
				aria-invalid={error(field) ? true : undefined}
				aria-describedby={describe(field, Boolean(help))}
				disabled={pending}
				{...props}
			/>
			{after(field, help)}
		</div>
	);

	return (
		<form
			data-confirm-access
			ref={ref}
			className={styles.form}
			action={formAction}
			noValidate
		>
			{input(
				"legalName",
				"Legal name",
				{
					autoComplete: "organization",
					defaultValue: saved?.legalName ?? "",
					maxLength: 160,
					required: true,
				},
				"The person or business the invoice is made out to, as on the PAN.",
			)}
			{input("addressLine1", "Address", {
				autoComplete: "address-line1",
				defaultValue: saved?.addressLine1 ?? "",
				maxLength: 200,
				required: true,
			})}
			{input("addressLine2", "Address line 2 (optional)", {
				autoComplete: "address-line2",
				defaultValue: saved?.addressLine2 ?? "",
				maxLength: 200,
			})}
			<div className={styles.row}>
				{input("city", "City", {
					autoComplete: "address-level2",
					defaultValue: saved?.city ?? "",
					maxLength: 100,
					required: true,
				})}
				<div className={styles.field}>
					<label className={styles.label} htmlFor={`${id}stateCode`}>
						State
					</label>
					<Select
						id={`${id}stateCode`}
						name="stateCode"
						className={styles.input}
						defaultValue={saved?.stateCode ?? ""}
						aria-invalid={error("stateCode") ? true : undefined}
						aria-describedby={describe("stateCode")}
						disabled={pending}
						required
					>
						<option value="" disabled>
							Choose…
						</option>
						{GST_STATES.map(([code, name]) => (
							<option key={code} value={code}>
								{name}
							</option>
						))}
					</Select>
					{after("stateCode")}
				</div>
				{input("postcode", "PIN code", {
					autoComplete: "postal-code",
					inputMode: "numeric",
					defaultValue: saved?.postcode ?? "",
					maxLength: 7,
					required: true,
				})}
			</div>
			{input(
				"pan",
				"PAN",
				{
					autoComplete: "off",
					autoCapitalize: "characters",
					maxLength: 10,
					spellCheck: false,
					placeholder: "ABCDE1234F",
					required: true,
				},
				"Needed for tax records on what we pay out.",
			)}
			{input(
				"gstin",
				"GSTIN (optional)",
				{
					autoComplete: "off",
					autoCapitalize: "characters",
					defaultValue: saved?.gstin ?? "",
					maxLength: 15,
					spellCheck: false,
					placeholder: "32ABCDE1234F1Z5",
				},
				"If registered for GST. It must be for the state above and hold the PAN.",
			)}
			{input(
				"billingEmail",
				"Billing email",
				{
					type: "email",
					autoComplete: "email",
					defaultValue: saved?.billingEmail ?? "",
					maxLength: 254,
					spellCheck: false,
					required: true,
				},
				"Where invoices are sent.",
			)}
			{failed && !failed.field ? (
				<p className={styles.formError} role="alert">
					<ErrorIcon />
					{failed.message}
				</p>
			) : null}
			<div className={styles.actions}>
				<button
					type="submit"
					className={styles.primary}
					disabled={pending}
					aria-busy={pending || undefined}
				>
					{pending ? "Saving…" : submitLabel}
				</button>
				{onCancel ? (
					<button
						type="button"
						className={styles.secondary}
						onClick={onCancel}
						disabled={pending}
					>
						Cancel
					</button>
				) : null}
			</div>
		</form>
	);
}
