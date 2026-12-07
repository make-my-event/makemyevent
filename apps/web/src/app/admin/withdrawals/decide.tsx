"use client";

import { useActionState, useId, useState } from "react";
import { ErrorIcon } from "@/components/error-icon";
import styles from "@/app/dashboard/payouts/payouts.module.css";
import admin from "./admin.module.css";
import type { AdminResult, RevealResult } from "./actions";

type Act<R> = (previous: R, form: FormData) => Promise<R>;

/** Reveal, Mark sent with the UTR, or Not sent with a reason. */
export function DecideWithdrawal({
	held,
	reveal,
	pay,
	reject,
}: {
	held: boolean;
	reveal: Act<RevealResult>;
	pay: Act<AdminResult>;
	reject: Act<AdminResult>;
}) {
	const id = useId();
	const [shown, revealAction, revealing] = useActionState(reveal, null);
	const [paid, payAction, paying] = useActionState(pay, null);
	const [rejected, rejectAction, rejecting] = useActionState(reject, null);
	const [rejectOpen, setRejectOpen] = useState(false);
	const busy = revealing || paying || rejecting;

	return (
		<div className={admin.decide}>
			{shown?.ok ? (
				<dl className={`${styles.details} ${admin.revealed}`}>
					<dt>Full destination</dt>
					<dd className={styles.mono}>{shown.destination}</dd>
					<dt>Full PAN</dt>
					<dd className={styles.mono}>{shown.pan ?? "—"}</dd>
				</dl>
			) : (
				<form action={revealAction}>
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

			<form action={payAction} className={admin.inline} noValidate>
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
						disabled={busy || held}
						aria-describedby={held ? `${id}held` : undefined}
						required
					/>
				</div>
				<button
					type="submit"
					className={styles.primary}
					disabled={busy || held}
					aria-busy={paying || undefined}
				>
					{paying ? "Saving…" : "Mark sent"}
				</button>
			</form>
			{held ? (
				<p className={styles.help} id={`${id}held`}>
					A new destination: it can be sent once the hold ends.
				</p>
			) : null}
			{paid && !paid.ok ? (
				<p className={styles.formError} role="alert">
					<ErrorIcon />
					{paid.message}
				</p>
			) : null}

			{rejectOpen ? (
				<form action={rejectAction} className={styles.form} noValidate>
					<div className={styles.field}>
						<label className={styles.label} htmlFor={`${id}reason`}>
							Why it isn't sent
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
							{rejecting ? "Saving…" : "Don't send it"}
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
					Don't send it…
				</button>
			)}
		</div>
	);
}
