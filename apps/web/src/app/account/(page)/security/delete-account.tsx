"use client";

import { useActionState, useEffect, useId, useRef, useState } from "react";
import { ErrorLine } from "@/app/signin/error-line";
import form from "@/app/signin/signin.module.css";
import styles from "@/app/signin/two-step.module.css";
import { type DeleteAccountState, deleteAccount } from "./delete-actions";

/**
 * Delete account: what still stands in the way, or a button that asks once
 * more, in place, with the email typed out (GitHub asks for a name). Paid
 * orders are kept for tax law, and the screen says so before anything goes.
 */
export function DeleteAccount({
	email,
	blockers,
}: {
	email: string;
	/** Why it can't be deleted yet; empty when it can. */
	blockers: string[];
}) {
	const [state, run, deleting] = useActionState<DeleteAccountState, FormData>(
		deleteAccount,
		null,
	);
	const [confirming, setConfirming] = useState(false);
	const inputRef = useRef<HTMLInputElement>(null);
	const inputId = useId();
	useEffect(() => {
		if (confirming) inputRef.current?.focus();
	}, [confirming]);

	return (
		<section className={styles.section} aria-labelledby="delete-title">
			<h2 className={styles.h2} id="delete-title">
				Delete account
			</h2>
			<p className={styles.text}>
				Deletes your sign-in, your name and email, your free registrations, and
				your bank, UPI and PAN details. Paid orders are kept, without your
				account, for as long as tax law requires. This can&rsquo;t be undone.
			</p>
			{blockers.length > 0 ? (
				<>
					<p className={styles.text}>You can&rsquo;t delete it yet:</p>
					<ul className={styles.text}>
						{blockers.map((text) => (
							<li key={text}>{text}</li>
						))}
					</ul>
				</>
			) : confirming ? (
				<form data-confirm-access action={run}>
					<div className={form.field}>
						<label className={form.label} htmlFor={inputId}>
							Type <strong>{email}</strong> to confirm
						</label>
						<input
							ref={inputRef}
							className={form.input}
							id={inputId}
							name="confirm"
							type="email"
							inputMode="email"
							autoComplete="off"
							autoCapitalize="none"
							spellCheck={false}
							required
							aria-describedby="delete-error"
						/>
					</div>
					<ErrorLine
						id="delete-error"
						message={state?.error}
						attempt={state?.attempt ?? 0}
					/>
					<div className={styles.row}>
						<button type="submit" className={styles.danger} disabled={deleting}>
							{deleting ? "Deleting…" : "Delete my account"}
						</button>
						<button
							type="button"
							className={styles.secondary}
							onClick={() => setConfirming(false)}
						>
							Keep my account
						</button>
					</div>
				</form>
			) : (
				<div className={styles.row}>
					<button
						type="button"
						className={styles.danger}
						onClick={() => setConfirming(true)}
					>
						Delete account
					</button>
				</div>
			)}
		</section>
	);
}
