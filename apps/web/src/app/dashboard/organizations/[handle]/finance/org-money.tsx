"use client";

import { useActionState, useCallback, useEffect, useState } from "react";
import { ErrorIcon } from "@/components/error-icon";
import { useOnline } from "@/components/ui/use-online";
import type { WithdrawResult } from "@/app/dashboard/[event]/finance/withdraw-actions";
import {
	BillingForm,
	SavedBilling,
	type SavedBillingView,
} from "@/app/dashboard/payouts/billing-form";
import type {
	BillingSaveResult,
	PayoutSaveResult,
} from "@/app/dashboard/payouts/payout-actions";
import {
	PayoutForm,
	SavedDetails,
	type SavedPayoutView,
} from "@/app/dashboard/payouts/payout-form";
import form from "@/app/dashboard/payouts/payouts.module.css";
import { Popup } from "@/app/dashboard/popup";
import styles from "./org-finance.module.css";

type Action<R> = (previous: R, data: FormData) => Promise<R>;

/** A key for this one press: pressing twice asks once. */
function newKey(): string {
	return crypto.randomUUID().replaceAll("-", "");
}

/**
 * The organization's Withdraw button and the one popup it opens. With bank
 * and billing details saved, the popup confirms the amount, the events and
 * where it goes: the second click sends it. With either missing, the same
 * popup asks for it first, then confirms, so nobody leaves the page to
 * withdraw. The server works out the events and the amount again.
 */
export function OrgWithdraw({
	text,
	amount,
	events,
	ready,
	bank,
	billing,
	ownDetails,
	withdraw,
	saveBank,
	saveBilling,
}: {
	/** The line beside the button, in words. */
	text: string;
	amount: string;
	events: number;
	/** Something is ready to withdraw now. */
	ready: boolean;
	bank: SavedPayoutView | null;
	billing: SavedBillingView | null;
	/** Ready events with payout details of their own, which go there. */
	ownDetails: number;
	withdraw: Action<WithdrawResult>;
	saveBank: Action<PayoutSaveResult>;
	saveBilling: Action<BillingSaveResult>;
}) {
	const online = useOnline();
	const [open, setOpen] = useState(false);
	const [sent, setSent] = useState(false);
	const close = useCallback(() => setOpen(false), []);
	const step = !bank ? "bank" : !billing ? "billing" : "confirm";

	return (
		<div className={styles.withdraw}>
			<p className={styles.withdrawText}>
				{online ? text : "You're offline. Withdraw once you're back online."}
			</p>
			<button
				type="button"
				className={styles.withdrawButton}
				disabled={!ready || !online}
				onClick={() => {
					setSent(false);
					setOpen(true);
				}}
			>
				{ready ? `Withdraw ${amount}` : "Withdraw"}
			</button>
			{sent ? (
				<p className={styles.sentNote} role="status">
					Asked for. We email you once it's sent.
				</p>
			) : null}
			<Popup
				open={open}
				onClose={close}
				title={
					step === "bank"
						? "Where should we send it?"
						: step === "billing"
							? "Who are invoices made out to?"
							: `Withdraw ${amount}`
				}
				className={styles.popup}
			>
				{step === "bank" ? (
					<BankStep save={saveBank} onCancel={close} />
				) : step === "billing" ? (
					<BillingStep save={saveBilling} onCancel={close} />
				) : (
					<Confirm
						amount={amount}
						events={events}
						bank={bank}
						ownDetails={ownDetails}
						action={withdraw}
						onDone={() => {
							setOpen(false);
							setSent(true);
						}}
						onCancel={close}
					/>
				)}
			</Popup>
		</div>
	);
}

function BankStep({
	save,
	onCancel,
}: {
	save: Action<PayoutSaveResult>;
	onCancel: () => void;
}) {
	const [state, formAction, pending] = useActionState(save, null);
	return (
		<>
			<p className={form.lead}>
				Add the bank account or UPI ID this organization's withdrawals go to.
				Next, billing details, then you confirm.
			</p>
			<PayoutForm
				formAction={formAction}
				pending={pending}
				state={state}
				saved={null}
				onCancel={onCancel}
				submitLabel="Save and continue"
			/>
		</>
	);
}

function BillingStep({
	save,
	onCancel,
}: {
	save: Action<BillingSaveResult>;
	onCancel: () => void;
}) {
	const [state, formAction, pending] = useActionState(save, null);
	return (
		<>
			<p className={form.lead}>
				Who MakeMyEvent's fee invoices are made out to. The PAN is needed to
				withdraw. Then you confirm.
			</p>
			<BillingForm
				formAction={formAction}
				pending={pending}
				state={state}
				saved={null}
				onCancel={onCancel}
				submitLabel="Save and continue"
			/>
		</>
	);
}

function Confirm({
	amount,
	events,
	bank,
	ownDetails,
	action,
	onDone,
	onCancel,
}: {
	amount: string;
	events: number;
	bank: SavedPayoutView | null;
	ownDetails: number;
	action: Action<WithdrawResult>;
	onDone: () => void;
	onCancel: () => void;
}) {
	// One key while the popup is open: a retry after a dropped connection is
	// the same press.
	const [key] = useState(newKey);
	const [state, formAction, pending] = useActionState(action, null);
	const online = useOnline();
	useEffect(() => {
		if (state?.ok) onDone();
	}, [state, onDone]);
	const failed = state && !state.ok ? state : null;

	return (
		<form className={form.form} action={formAction}>
			<input type="hidden" name="key" value={key} />
			<p className={styles.confirmText}>
				Send <span className={styles.num}>{amount}</span>, everything ready from{" "}
				{events} {events === 1 ? "event" : "events"}
				{bank
					? `, to ${bank.method === "upi" ? "UPI ID" : "bank account"} ${bank.destinationHint}, ${bank.holderName}.`
					: "."}
			</p>
			{ownDetails > 0 ? (
				<p className={form.lead}>
					{ownDetails === events
						? "These events have payout details of their own; each one's share goes there."
						: `${ownDetails} of them ${ownDetails === 1 ? "has" : "have"} payout details of ${ownDetails === 1 ? "its" : "their"} own; that share goes there.`}
				</p>
			) : null}
			{failed ? (
				<p className={form.formError} role="alert">
					<ErrorIcon />
					{failed.message}
				</p>
			) : null}
			{!online ? (
				<p className={form.formError} role="alert">
					<ErrorIcon />
					You're offline. Withdraw once you're back online.
				</p>
			) : null}
			<div className={form.actions}>
				<button
					type="submit"
					className={form.primary}
					disabled={pending || !online}
					aria-busy={pending || undefined}
				>
					{pending ? "Asking…" : `Withdraw ${amount}`}
				</button>
				<button
					type="button"
					className={form.secondary}
					onClick={onCancel}
					disabled={pending}
				>
					Cancel
				</button>
			</div>
		</form>
	);
}

/**
 * Where the organization's money goes and who its invoices are made out
 * to: the default for every event of its, unless an event's Finance page
 * sets its own. Each changes in a popup, in place.
 */
export function OrgPayoutPanel({
	orgName,
	bank,
	billing,
	saveBank,
	saveBilling,
}: {
	orgName: string;
	bank: SavedPayoutView | null;
	billing: SavedBillingView | null;
	saveBank: Action<PayoutSaveResult>;
	saveBilling: Action<BillingSaveResult>;
}) {
	const [open, setOpen] = useState<"bank" | "billing" | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const done = useCallback((text: string) => {
		setOpen(null);
		setNotice(text);
	}, []);
	const close = useCallback(() => setOpen(null), []);
	const show = (which: "bank" | "billing") => {
		setNotice(null);
		setOpen(which);
	};

	return (
		<section className={form.card} aria-labelledby="org-payout-title">
			<div className={form.cardHead}>
				<h3 className={form.title} id="org-payout-title">
					Payout details
				</h3>
			</div>
			<p className={form.lead}>
				{bank
					? `Withdrawals from ${orgName}'s events go here, unless an event's Finance page sets its own.`
					: "No bank details yet. Add where withdrawals should go."}
			</p>
			{bank ? <SavedDetails saved={bank} /> : null}
			<p className={styles.billingLine}>
				{billing
					? `Invoices to ${billing.legalName}, PAN ${billing.panHint}.`
					: "No billing details yet. Add them before withdrawing: the PAN is needed."}
			</p>
			<div className={form.headActions}>
				<button
					type="button"
					className={form.secondary}
					onClick={() => show("bank")}
				>
					{bank ? "Change bank details" : "Add bank details"}
				</button>
				<button
					type="button"
					className={form.secondary}
					onClick={() => show("billing")}
				>
					{billing ? "Billing details" : "Add billing details"}
				</button>
			</div>
			{notice ? (
				<p className={form.saved} role="status">
					{notice}
				</p>
			) : null}

			<Popup
				open={open === "bank"}
				onClose={close}
				title={bank ? "Change bank details" : "Add bank details"}
				className={styles.popup}
			>
				<BankChange
					saved={bank}
					save={saveBank}
					onDone={() =>
						done(
							"Bank details saved. We've emailed the owner about the change.",
						)
					}
					onCancel={close}
				/>
			</Popup>
			<Popup
				open={open === "billing"}
				onClose={close}
				title="Billing details"
				className={styles.popup}
			>
				<BillingChange
					saved={billing}
					save={saveBilling}
					onDone={() =>
						done(
							"Billing details saved. We've emailed the owner about the change.",
						)
					}
					onCancel={close}
				/>
			</Popup>
		</section>
	);
}

function BankChange({
	saved,
	save,
	onDone,
	onCancel,
}: {
	saved: SavedPayoutView | null;
	save: Action<PayoutSaveResult>;
	onDone: () => void;
	onCancel: () => void;
}) {
	const [state, formAction, pending] = useActionState(save, null);
	useEffect(() => {
		if (state?.ok) onDone();
	}, [state, onDone]);
	return (
		<>
			<p className={form.lead}>
				The account number and UPI ID are never shown again once saved, so enter
				them in full. The owner is emailed whenever these change.
			</p>
			<PayoutForm
				formAction={formAction}
				pending={pending}
				state={state}
				saved={saved}
				onCancel={onCancel}
			/>
		</>
	);
}

function BillingChange({
	saved,
	save,
	onDone,
	onCancel,
}: {
	saved: SavedBillingView | null;
	save: Action<BillingSaveResult>;
	onDone: () => void;
	onCancel: () => void;
}) {
	const [editing, setEditing] = useState(saved === null);
	const [state, formAction, pending] = useActionState(save, null);
	useEffect(() => {
		if (state?.ok) onDone();
	}, [state, onDone]);

	if (editing || !saved)
		return (
			<>
				<p className={form.lead}>
					Who MakeMyEvent's fee invoices are made out to, and the PAN
					withdrawals are recorded against.
				</p>
				<BillingForm
					formAction={formAction}
					pending={pending}
					state={state}
					saved={saved}
					onCancel={saved ? () => setEditing(false) : onCancel}
				/>
			</>
		);
	return (
		<>
			<SavedBilling saved={saved} />
			<div className={form.headActions}>
				<button
					type="button"
					className={form.primary}
					onClick={() => setEditing(true)}
				>
					Change
				</button>
			</div>
		</>
	);
}
