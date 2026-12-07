"use client";

import { useActionState, useEffect, useId, useRef, useState } from "react";
import { ErrorIcon } from "@/components/error-icon";
import form from "../../payouts/payouts.module.css";
import styles from "./finance.module.css";
import type { WithdrawResult } from "./withdraw-actions";

type Action = (
	previous: WithdrawResult,
	data: FormData,
) => Promise<WithdrawResult>;

/** A key for this one request: pressing twice asks once. */
function newKey(): string {
	return crypto.randomUUID().replaceAll("-", "");
}

/**
 * The withdrawal line's button and, once pressed, a confirmation: the whole
 * balance, to the event's payout details as the panel beside shows them.
 * The server works out the amount and the destination again.
 */
export function WithdrawPanel({
	text,
	amount,
	destination,
	action,
}: {
	text: string;
	amount: string;
	/** Where it goes, in words. */
	destination: { label: string; holder: string };
	action: Action;
}) {
	const [open, setOpen] = useState(false);
	const [key, setKey] = useState("");
	const [state, formAction, pending] = useActionState(action, null);
	const opener = useRef<HTMLButtonElement>(null);
	const formId = useId();
	const failed = state && !state.ok ? state : null;

	// A fresh key each time it opens; kept while open, so a retry after a
	// dropped connection is the same request.
	useEffect(() => {
		if (open) setKey(newKey());
	}, [open]);

	useEffect(() => {
		if (state?.ok) setOpen(false);
	}, [state]);

	const close = () => {
		setOpen(false);
		opener.current?.focus();
	};

	return (
		<>
			<div className={styles.withdraw}>
				<p className={styles.withdrawText}>{text}</p>
				<button
					ref={opener}
					type="button"
					className={styles.withdrawButton}
					onClick={() => (open ? close() : setOpen(true))}
					aria-expanded={open}
					aria-controls={formId}
					disabled={pending}
				>
					Withdraw
				</button>
			</div>
			{open ? (
				<form
					className={`${form.form} ${styles.withdrawForm}`}
					action={formAction}
					id={formId}
					aria-label="Withdraw"
				>
					<input type="hidden" name="key" value={key} />
					<p className={styles.confirmText}>
						Send <span className={styles.num}>{amount}</span> to{" "}
						{destination.label}, {destination.holder}.
					</p>
					{failed ? (
						<p className={form.formError} role="alert">
							<ErrorIcon />
							{failed.message}
						</p>
					) : null}
					<div className={form.actions}>
						<button
							type="submit"
							className={form.primary}
							disabled={pending || !key}
							aria-busy={pending || undefined}
						>
							{pending ? "Asking…" : `Withdraw ${amount}`}
						</button>
						<button
							type="button"
							className={form.secondary}
							onClick={close}
							disabled={pending}
						>
							Cancel
						</button>
					</div>
				</form>
			) : null}
		</>
	);
}

/** Cancels a withdrawal still waiting. */
export function CancelWithdrawal({ action }: { action: Action }) {
	const [state, formAction, pending] = useActionState(action, null);
	return (
		<form action={formAction} className={styles.cancelForm}>
			<button
				type="submit"
				className={form.secondary}
				disabled={pending}
				aria-busy={pending || undefined}
			>
				{pending ? "Cancelling…" : "Cancel withdrawal"}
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
