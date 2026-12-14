"use client";

import { useEffect, useId, useRef, useState, useTransition } from "react";
import { startTransfer, withdrawTransfer } from "./transfer-actions";
import styles from "./ticket.module.css";

/**
 * "Transfer ticket": their name and email, a plain word that any payment
 * between them is their own, then Send. While it waits for the new person
 * to accept, the page says so and offers "Take it back". Either way the
 * page reloads to show where things stand.
 */
export function TransferSelf({
	token,
	pending,
}: {
	token: string;
	/** A transfer waiting to be accepted: to whom. */
	pending: { name: string; email: string } | null;
}) {
	const id = useId();
	const [open, setOpen] = useState(false);
	const [returning, setReturning] = useState(false);
	const [busy, start] = useTransition();
	const [error, setError] = useState<string | null>(null);
	const heading = useRef<HTMLParagraphElement>(null);
	const opener = useRef<HTMLButtonElement>(null);

	useEffect(() => {
		if (open) heading.current?.focus();
		else if (returning) opener.current?.focus();
	}, [open, returning]);

	if (pending)
		return (
			<div className={styles.cancel}>
				<p className={styles.transferWaiting} role="status">
					Waiting for <strong>{pending.name}</strong> ({pending.email}) to
					accept. Your pass works until they do.
				</p>
				<button
					type="button"
					className={styles.cancelOpen}
					disabled={busy}
					aria-busy={busy}
					onClick={() => {
						setError(null);
						start(async () => {
							const result = await withdrawTransfer(token);
							// Done, the action's answer brings the page back without it.
							if (!result.ok) setError(result.message);
						});
					}}
				>
					{busy ? "Taking it back…" : "Take it back"}
				</button>
				{error ? (
					<p className={styles.offerError} role="alert">
						{error}
					</p>
				) : null}
			</div>
		);

	function send(form: FormData) {
		setError(null);
		start(async () => {
			const result = await startTransfer(token, {
				name: String(form.get("name") ?? ""),
				email: String(form.get("email") ?? ""),
			});
			if (!result.ok) {
				setError(result.message);
				return;
			}
			// The action's answer brings the page back, showing it waiting.
			setOpen(false);
		});
	}

	return (
		<div className={styles.cancel}>
			{open ? (
				<div className={styles.expand}>
					<div className={styles.expandInner}>
						<form
							className={styles.transferForm}
							// Not action=: React empties a form after its action, and a
							// refused send should keep what was typed.
							onSubmit={(event) => {
								event.preventDefault();
								send(new FormData(event.currentTarget));
							}}
						>
							<p className={styles.cancelQuestion} ref={heading} tabIndex={-1}>
								Send your ticket to someone else
							</p>
							<p className={styles.hint}>
								They get an email to accept it. Once they do, they get their own
								pass and yours stops working.
							</p>
							<div className={styles.transferField}>
								<label htmlFor={`${id}name`}>Their name</label>
								<input
									id={`${id}name`}
									name="name"
									className={styles.transferInput}
									autoComplete="off"
									maxLength={120}
									required
								/>
							</div>
							<div className={styles.transferField}>
								<label htmlFor={`${id}email`}>Their email</label>
								<input
									id={`${id}email`}
									name="email"
									type="email"
									className={styles.transferInput}
									autoComplete="off"
									spellCheck={false}
									maxLength={320}
									required
								/>
							</div>
							<p className={styles.hint}>
								Any payment between you is your own arrangement: the organizer
								and MakeMyEvent aren't part of it.
							</p>
							{error ? (
								<p className={styles.offerError} role="alert">
									{error}
								</p>
							) : null}
							<div className={styles.cancelButtons}>
								<button
									type="submit"
									className={styles.transferSend}
									disabled={busy}
									aria-busy={busy}
								>
									{busy ? "Sending…" : "Send ticket"}
								</button>
								<button
									type="button"
									className={styles.cancelKeep}
									disabled={busy}
									onClick={() => {
										setOpen(false);
										setReturning(true);
										setError(null);
									}}
								>
									Keep it
								</button>
							</div>
						</form>
					</div>
				</div>
			) : (
				<button
					type="button"
					ref={opener}
					className={styles.cancelOpen}
					onClick={() => setOpen(true)}
				>
					Transfer ticket
				</button>
			)}
		</div>
	);
}
