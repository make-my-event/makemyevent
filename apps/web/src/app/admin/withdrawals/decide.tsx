"use client";

import { useActionState, useCallback, useEffect, useId, useState } from "react";
import { copyText } from "@/components/ui/use-copy";
import { Popup } from "@/app/dashboard/popup";
import { ErrorIcon } from "@/components/error-icon";
import styles from "@/app/dashboard/payouts/payouts.module.css";
import admin from "./admin.module.css";
import type { AdminResult, RevealResult } from "./actions";

type Act<R> = (previous: R, form: FormData) => Promise<R>;

/** Reveal, Mark sent with the UTR, or Not sent with a reason. */
export function DecideWithdrawal({
	held,
	amount,
	reveal,
	pay,
	reject,
	onDone,
}: {
	held: boolean;
	/** The amount to send, in words: copied as plain digits. */
	amount: string;
	reveal: Act<RevealResult>;
	pay: Act<AdminResult>;
	reject: Act<AdminResult>;
	/** Called once it's marked sent or turned down. */
	onDone?: () => void;
}) {
	const id = useId();
	const [shown, revealAction, revealing] = useActionState(reveal, null);
	const [paid, payAction, paying] = useActionState(pay, null);
	const [rejected, rejectAction, rejecting] = useActionState(reject, null);
	const [rejectOpen, setRejectOpen] = useState(false);
	const busy = revealing || paying || rejecting;
	// Nobody can send without the full details, so it can't be marked sent
	// before they're on screen: a wrong row can't be marked by a slip.
	const locked = held || !shown?.ok;
	const why = held ? `${id}held` : !shown?.ok ? `${id}reveal` : undefined;

	useEffect(() => {
		if (paid?.ok || rejected?.ok) onDone?.();
	}, [paid, rejected, onDone]);

	return (
		<div className={admin.decide}>
			{shown?.ok ? (
				<dl className={`${styles.details} ${admin.revealed}`}>
					<dt>Full destination</dt>
					<dd className={admin.copyRow}>
						<span className={styles.mono}>{shown.destination}</span>
						<CopyButton text={shown.destination} label="destination" />
					</dd>
					<dt>Amount</dt>
					<dd className={admin.copyRow}>
						<span className={styles.mono}>{amount}</span>
						<CopyButton text={amount.replace(/[^0-9.]/g, "")} label="amount" />
					</dd>
					<dt>Full PAN</dt>
					<dd className={styles.mono}>{shown.pan ?? "—"}</dd>
				</dl>
			) : (
				<form data-confirm-access action={revealAction}>
					<button type="submit" className={styles.secondary} disabled={busy}>
						{revealing ? "Revealing…" : "Reveal to send"}
					</button>
					{shown && !shown.ok ? (
						<p className={styles.formError} role="alert">
							<ErrorIcon />
							{shown.message}
						</p>
					) : null}
				</form>
			)}

			<form
				data-confirm-access
				action={payAction}
				className={admin.inline}
				noValidate
			>
				<div className={styles.field}>
					<label className={styles.label} htmlFor={`${id}utr`}>
						Bank reference (UTR)
					</label>
					<input
						id={`${id}utr`}
						name="utr"
						className={`${styles.input} ${styles.mono}`}
						autoComplete="off"
						spellCheck={false}
						maxLength={40}
						disabled={busy || locked}
						aria-describedby={why}
						required
					/>
				</div>
				<button
					type="submit"
					className={styles.primary}
					disabled={busy || locked}
					aria-busy={paying || undefined}
				>
					{paying ? "Saving…" : "Mark sent"}
				</button>
			</form>
			{held ? (
				<p className={styles.help} id={`${id}held`}>
					A new destination: it can be sent once the hold ends.
				</p>
			) : !shown?.ok ? (
				<p className={styles.help} id={`${id}reveal`}>
					Reveal the details first, to send it and then mark it sent.
				</p>
			) : null}
			{paid && !paid.ok ? (
				<p className={styles.formError} role="alert">
					<ErrorIcon />
					{paid.message}
				</p>
			) : null}

			{rejectOpen ? (
				<form
					data-confirm-access
					action={rejectAction}
					className={styles.form}
					noValidate
				>
					<div className={styles.field}>
						<label className={styles.label} htmlFor={`${id}reason`}>
							Why it isn’t sent
						</label>
						<textarea
							id={`${id}reason`}
							name="reason"
							className={`${styles.input} ${admin.reason}`}
							maxLength={500}
							rows={3}
							disabled={busy}
							required
						/>
						<p className={styles.help}>The organizer reads this in an email.</p>
					</div>
					{rejected && !rejected.ok ? (
						<p className={styles.formError} role="alert">
							<ErrorIcon />
							{rejected.message}
						</p>
					) : null}
					<div className={styles.actions}>
						<button
							type="submit"
							className={styles.secondary}
							disabled={busy}
							aria-busy={rejecting || undefined}
						>
							{rejecting ? "Saving…" : "Don’t send it"}
						</button>
						<button
							type="button"
							className={styles.secondary}
							onClick={() => setRejectOpen(false)}
							disabled={busy}
						>
							Back
						</button>
					</div>
				</form>
			) : (
				<button
					type="button"
					className={admin.textButton}
					onClick={() => setRejectOpen(true)}
					disabled={busy}
				>
					Don’t send it…
				</button>
			)}
		</div>
	);
}

/** Copies one value for the bank's form, and says so. */
function CopyButton({ text, label }: { text: string; label: string }) {
	const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
	useEffect(() => {
		if (state === "idle") return;
		const timer = setTimeout(() => setState("idle"), 2000);
		return () => clearTimeout(timer);
	}, [state]);
	return (
		<>
			<button
				type="button"
				className={admin.copy}
				onClick={async () =>
					setState((await copyText(text)) ? "copied" : "failed")
				}
				aria-label={`Copy ${label}`}
			>
				{state === "copied" ? "Copied" : "Copy"}
			</button>
			<span className={styles.srOnly} role="status">
				{state === "copied"
					? `Copied the ${label}.`
					: state === "failed"
						? `Couldn’t copy the ${label}. Select it and copy it instead.`
						: ""}
			</span>
		</>
	);
}

/**
 * A row's Send button and the popup it opens: the details, Reveal, the
 * bank reference and Mark sent, or Don't send it. Closes once decided; the
 * row then moves to Decided.
 */
export function SendWithdrawal({
	title,
	details,
	held,
	amount,
	reveal,
	pay,
	reject,
}: {
	title: string;
	details: React.ReactNode;
	held: boolean;
	amount: string;
	reveal: Act<RevealResult>;
	pay: Act<AdminResult>;
	reject: Act<AdminResult>;
}) {
	const [open, setOpen] = useState(false);
	const close = useCallback(() => setOpen(false), []);
	return (
		<>
			<button
				type="button"
				className={held ? styles.secondary : styles.primary}
				onClick={() => setOpen(true)}
			>
				{held ? "Open" : "Send"}
			</button>
			<Popup open={open} onClose={close} title={title} className={admin.popup}>
				{details}
				<DecideWithdrawal
					held={held}
					amount={amount}
					reveal={reveal}
					pay={pay}
					reject={reject}
					onDone={close}
				/>
			</Popup>
		</>
	);
}
