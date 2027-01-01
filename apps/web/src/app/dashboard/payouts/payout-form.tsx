"use client";

import type { PayoutField } from "@makemyevent/core";
import { useActionState, useEffect, useId, useRef, useState } from "react";
import { ErrorIcon } from "@/components/error-icon";
import type { PayoutSaveResult } from "./payout-actions";
import styles from "./payouts.module.css";

/** Saved details as a screen may show them; dates already in words. */
export type SavedPayoutView = {
	method: "bank" | "upi";
	holderName: string;
	ifsc: string | null;
	destinationHint: string;
	changed: string;
};

/**
 * Where the money goes: the saved details, with Edit; or, with none saved
 * yet, the form. The account number and UPI ID are never sent back to the
 * browser once saved, so editing asks for them whole again.
 */
export function PayoutDetails({
	saved,
	action,
	lead,
	told = "the owner",
	heading: Heading = "h2",
	headActions = null,
	changeLabel = "Change",
	startBlank = false,
}: {
	saved: SavedPayoutView | null;
	action: (
		state: PayoutSaveResult,
		form: FormData,
	) => Promise<PayoutSaveResult>;
	lead: string;
	/** Who the change email went to, in words. */
	told?: string;
	/** The card's heading level where it sits on the page. */
	heading?: "h2" | "h3";
	/** More buttons beside Change, while the saved details show. */
	headActions?: React.ReactNode;
	changeLabel?: string;
	/** The form starts empty, not from the saved details (a default
	 * being replaced for one event). */
	startBlank?: boolean;
}) {
	const [editing, setEditing] = useState(saved === null);
	const [state, formAction, pending] = useActionState(action, null);
	const [justSaved, setJustSaved] = useState(false);

	// A save lands: back to the saved details, which the page now shows.
	useEffect(() => {
		if (state?.ok) {
			setEditing(false);
			setJustSaved(true);
		}
	}, [state]);

	return (
		<section className={styles.card} aria-labelledby="payout-title">
			<div className={styles.cardHead}>
				<Heading className={styles.title} id="payout-title">
					Payout details
				</Heading>
				{saved && !editing ? (
					<div className={styles.headActions}>
						{headActions}
						<button
							type="button"
							className={styles.secondary}
							onClick={() => {
								setEditing(true);
								setJustSaved(false);
							}}
						>
							{changeLabel}
						</button>
					</div>
				) : null}
			</div>
			<p className={styles.lead}>{lead}</p>

			{editing ? (
				<PayoutForm
					formAction={formAction}
					pending={pending}
					state={state}
					saved={startBlank ? null : saved}
					onCancel={saved ? () => setEditing(false) : null}
				/>
			) : saved ? (
				<>
					<SavedDetails saved={saved} />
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

export function SavedDetails({ saved }: { saved: SavedPayoutView }) {
	return (
		<dl className={styles.details}>
			<dt>Sent to</dt>
			<dd>
				{saved.method === "bank" ? "Bank account " : "UPI "}
				<span className={styles.mono}>{saved.destinationHint}</span>
				{saved.ifsc ? (
					<>
						{" · "}
						<span className={styles.mono}>{saved.ifsc}</span>
					</>
				) : null}
			</dd>
			<dt>Name on account</dt>
			<dd>{saved.holderName}</dd>
			<dt>Last changed</dt>
			<dd>{saved.changed}</dd>
		</dl>
	);
}

/** The fields of a destination: bank account or UPI ID. */
export function DestinationFields({
	state,
	pending,
	initialMethod = "bank",
	initialHolder = "",
}: {
	state: { ok: false; field?: PayoutField; message: string } | null;
	pending: boolean;
	initialMethod?: "bank" | "upi";
	initialHolder?: string;
}) {
	const id = useId();
	const [method, setMethod] = useState(initialMethod);
	const error = (field: PayoutField) =>
		state?.field === field ? state.message : undefined;
	const describe = (field: PayoutField, help?: boolean) =>
		[
			help ? `${id}${field}-help` : "",
			error(field) ? `${id}${field}-error` : "",
		]
			.filter(Boolean)
			.join(" ") || undefined;

	const input = (
		field: PayoutField,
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
				required
				{...props}
			/>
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
		</div>
	);

	return (
		<>
			<fieldset className={styles.methods}>
				<legend>Send money to</legend>
				{(
					[
						["bank", "Bank account"],
						["upi", "UPI ID"],
					] as const
				).map(([value, label]) => (
					<label key={value} className={styles.method}>
						<input
							type="radio"
							name="method"
							value={value}
							checked={method === value}
							onChange={() => setMethod(value)}
							disabled={pending}
						/>
						{label}
					</label>
				))}
			</fieldset>
			{input(
				"holderName",
				"Name on the account",
				{
					autoComplete: "name",
					defaultValue: initialHolder,
					maxLength: 120,
				},
				"As your bank has it. We check it matches before sending money.",
			)}
			{method === "bank" ? (
				<>
					<div className={styles.row}>
						{input("accountNumber", "Account number", {
							inputMode: "numeric",
							autoComplete: "off",
							maxLength: 24,
							spellCheck: false,
						})}
						{input("confirmAccountNumber", "Account number again", {
							inputMode: "numeric",
							autoComplete: "off",
							maxLength: 24,
							spellCheck: false,
						})}
					</div>
					{input(
						"ifsc",
						"IFSC",
						{
							autoComplete: "off",
							autoCapitalize: "characters",
							maxLength: 11,
							spellCheck: false,
							placeholder: "HDFC0001234",
						},
						"11 characters, printed on your cheque book and passbook.",
					)}
				</>
			) : (
				input("upiId", "UPI ID", {
					autoComplete: "off",
					autoCapitalize: "none",
					maxLength: 320,
					spellCheck: false,
					placeholder: "name@okhdfcbank",
				})
			)}
		</>
	);
}

export function PayoutForm({
	formAction,
	pending,
	state,
	saved,
	onCancel,
	submitLabel = "Save payout details",
}: {
	formAction: (form: FormData) => void;
	pending: boolean;
	state: PayoutSaveResult;
	saved: SavedPayoutView | null;
	onCancel: (() => void) | null;
	submitLabel?: string;
}) {
	const failed = state && !state.ok ? state : null;
	const ref = useRef<HTMLFormElement>(null);
	// The field to fix gets focus, so it's read out and can be typed into.
	useEffect(() => {
		if (!failed?.field) return;
		ref.current
			?.querySelector<HTMLInputElement>(`[name="${failed.field}"]`)
			?.focus();
	}, [failed]);
	return (
		<form
			data-confirm-access
			ref={ref}
			className={styles.form}
			action={formAction}
			noValidate
		>
			<DestinationFields
				state={failed}
				pending={pending}
				initialMethod={saved?.method ?? "bank"}
				initialHolder={saved?.holderName ?? ""}
			/>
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
