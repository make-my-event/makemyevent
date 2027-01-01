"use client";

import { useActionState, useCallback, useEffect, useState } from "react";
import { ErrorIcon } from "@/components/error-icon";
import {
	BillingForm,
	SavedBilling,
	type SavedBillingView,
} from "../../payouts/billing-form";
import type {
	BillingSaveResult,
	PayoutSaveResult,
} from "../../payouts/payout-actions";
import {
	PayoutForm,
	SavedDetails,
	type SavedPayoutView,
} from "../../payouts/payout-form";
import form from "../../payouts/payouts.module.css";
import { Popup } from "../../popup";
import styles from "./finance.module.css";

type Source = "event" | "organization" | "host" | null;

type Action<R> = (previous: R, data: FormData) => Promise<R>;

/** What both resets answer with. */
type ResetResult =
	| { ok: true; at: number }
	| { ok: false; message: string }
	| null;

/**
 * Where this event's withdrawals go and who its invoices are made out to,
 * beside its Summary. The organization's details (or the host's own, for an
 * event without one) by default; anyone who manages the event's money can
 * set this event's own in either popup, and go back to the default.
 */
export function EventPayoutPanel({
	bank,
	bankSource,
	billing,
	billingSource,
	owner,
	saveBank,
	resetBank,
	saveBilling,
	resetBilling,
}: {
	bank: SavedPayoutView | null;
	bankSource: Source;
	billing: SavedBillingView | null;
	billingSource: Source;
	/** The default's owner in words: "Kochi Design Guild's" or "the host's". */
	owner: string;
	saveBank: Action<PayoutSaveResult>;
	resetBank: Action<PayoutSaveResult>;
	saveBilling: Action<BillingSaveResult>;
	resetBilling: Action<BillingSaveResult>;
}) {
	const [open, setOpen] = useState<"bank" | "billing" | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const done = useCallback((text: string) => {
		setOpen(null);
		setNotice(text);
	}, []);

	return (
		<section className={form.card} aria-labelledby="payout-title">
			<div className={form.cardHead}>
				<h3 className={form.title} id="payout-title">
					Payout details
				</h3>
			</div>
			<p className={form.lead}>{bankLead(bankSource, owner)}</p>
			{bank ? <SavedDetails saved={bank} /> : null}
			<p className={styles.billingLine}>
				{billing
					? `Invoices to ${billing.legalName}, PAN ${billing.panHint}${
							billingSource === "event" ? ", set for this event." : "."
						}`
					: "No billing details yet. Add them before withdrawing: the PAN is needed."}
			</p>
			<div className={form.headActions}>
				<button
					type="button"
					className={form.secondary}
					onClick={() => {
						setNotice(null);
						setOpen("bank");
					}}
				>
					Change bank details
				</button>
				<button
					type="button"
					className={form.secondary}
					onClick={() => {
						setNotice(null);
						setOpen("billing");
					}}
				>
					Billing details
				</button>
			</div>
			{notice ? (
				<p className={form.saved} role="status">
					{notice}
				</p>
			) : null}

			<Popup
				open={open === "bank"}
				onClose={() => setOpen(null)}
				title="Change bank details"
				className={styles.popup}
			>
				<BankPopup
					saved={bank}
					source={bankSource}
					owner={owner}
					save={saveBank}
					reset={resetBank}
					onDone={done}
					onCancel={() => setOpen(null)}
				/>
			</Popup>
			<Popup
				open={open === "billing"}
				onClose={() => setOpen(null)}
				title="Billing details"
				className={styles.popup}
			>
				<BillingPopup
					saved={billing}
					source={billingSource}
					owner={owner}
					save={saveBilling}
					reset={resetBilling}
					onDone={done}
					onCancel={() => setOpen(null)}
				/>
			</Popup>
		</section>
	);
}

function bankLead(source: Source, owner: string): string {
	if (source === "event")
		return `Set for this event only: its withdrawals go here, not to ${owner} details.`;
	if (source) return `This event’s withdrawals go to ${owner} bank details.`;
	return "No bank details are saved yet. Add where this event’s withdrawals should go.";
}

function BankPopup({
	saved,
	source,
	owner,
	save,
	reset,
	onDone,
	onCancel,
}: {
	saved: SavedPayoutView | null;
	source: Source;
	owner: string;
	save: Action<PayoutSaveResult>;
	reset: Action<PayoutSaveResult>;
	onDone: (text: string) => void;
	onCancel: () => void;
}) {
	const [state, formAction, pending] = useActionState(save, null);
	useEffect(() => {
		if (state?.ok) onDone("Bank details saved for this event.");
	}, [state, onDone]);

	return (
		<>
			<p className={form.lead}>
				{source === "event"
					? "This event has its own bank details. Change them, or go back to the default."
					: `Changes here apply to this event only. ${
							source
								? `${owner[0]?.toUpperCase()}${owner.slice(1)} details stay as they are.`
								: ""
						}`}
			</p>
			<PayoutForm
				formAction={formAction}
				pending={pending}
				state={state}
				saved={source === "event" ? saved : null}
				onCancel={onCancel}
				submitLabel="Save for this event"
			/>
			{source === "event" ? (
				<ResetButton
					action={reset}
					label={`Use ${owner} details`}
					onDone={() => onDone(`Back to ${owner} bank details.`)}
				/>
			) : null}
		</>
	);
}

function BillingPopup({
	saved,
	source,
	owner,
	save,
	reset,
	onDone,
	onCancel,
}: {
	saved: SavedBillingView | null;
	source: Source;
	owner: string;
	save: Action<BillingSaveResult>;
	reset: Action<BillingSaveResult>;
	onDone: (text: string) => void;
	onCancel: () => void;
}) {
	const [editing, setEditing] = useState(saved === null);
	const [state, formAction, pending] = useActionState(save, null);
	useEffect(() => {
		if (state?.ok) onDone("Billing details saved for this event.");
	}, [state, onDone]);

	if (editing)
		return (
			<>
				<p className={form.lead}>
					Who MakeMyEvent’s fee invoices for this event are made out to.
					{source && source !== "event"
						? ` Changes here apply to this event only; ${owner} details stay as they are.`
						: ""}
				</p>
				<BillingForm
					formAction={formAction}
					pending={pending}
					state={state}
					saved={saved}
					onCancel={saved ? () => setEditing(false) : onCancel}
					submitLabel="Save for this event"
				/>
			</>
		);

	return saved ? (
		<>
			<p className={form.lead}>
				{source === "event"
					? "Set for this event only."
					: `This event uses ${owner} billing details.`}
			</p>
			<SavedBilling saved={saved} />
			<div className={form.headActions}>
				<button
					type="button"
					className={form.primary}
					onClick={() => setEditing(true)}
				>
					{source === "event" ? "Change" : "Change for this event"}
				</button>
				{source === "event" ? (
					<ResetButton
						action={reset}
						label={`Use ${owner} details`}
						onDone={() => onDone(`Back to ${owner} billing details.`)}
					/>
				) : null}
			</div>
		</>
	) : null;
}

/** Removes the event's own details: it goes back to the default. */
function ResetButton({
	action,
	label,
	onDone,
}: {
	action: Action<ResetResult>;
	label: string;
	onDone: () => void;
}) {
	const [state, formAction, pending] = useActionState(action, null);
	useEffect(() => {
		if (state?.ok) onDone();
	}, [state, onDone]);
	return (
		<form data-confirm-access action={formAction}>
			<button
				type="submit"
				className={form.secondary}
				disabled={pending}
				aria-busy={pending || undefined}
			>
				{pending ? "Switching…" : label}
			</button>
			{state && !state.ok ? (
				<p className={form.formError} role="alert">
					<ErrorIcon />
					{state.message}
				</p>
			) : null}
		</form>
	);
}
