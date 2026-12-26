"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { HoldButton } from "@/components/ui/hold-button";
import { cancelSelf } from "./cancel-actions";
import styles from "./ticket.module.css";

/**
 * "Cancel my place" (or "Leave the waiting list"), then a plain question
 * before anything happens: the place goes to someone else and can't be
 * taken back from here. Done, the page reloads as a cancelled ticket.
 */
export function CancelSelf({
	token,
	waiting,
	applying = false,
	accepted = false,
}: {
	token: string;
	/** On the waiting list, rather than holding a place. */
	waiting: boolean;
	/** An application waiting for the host's decision, or rejected. */
	applying?: boolean;
	/** Accepted, and yet to pay for the place held. */
	accepted?: boolean;
}) {
	const words = accepted
		? {
				ask: "Turn down your place? It's let go, and you'd have to apply again.",
				hold: "Hold to turn it down",
				keep: "Keep it",
				open: "Turn down my place",
			}
		: applying
			? {
					ask: "Withdraw your application? The host won't see it any more.",
					hold: "Hold to withdraw",
					keep: "Keep it",
					open: "Withdraw my application",
				}
			: waiting
				? {
						ask: "Leave the waiting list? You'd lose your place in the queue.",
						hold: "Hold to leave the list",
						keep: "Stay on the list",
						open: "Leave the waiting list",
					}
				: {
						ask: "Cancel your place? Your pass stops working, and the place goes to someone else.",
						hold: "Hold to cancel my place",
						keep: "Keep my place",
						open: "Cancel my place",
					};
	const router = useRouter();
	const [asking, setAsking] = useState(false);
	const [pending, start] = useTransition();
	const [error, setError] = useState<string | null>(null);
	const question = useRef<HTMLParagraphElement>(null);
	const opener = useRef<HTMLButtonElement>(null);
	const [returning, setReturning] = useState(false);

	useEffect(() => {
		if (asking) question.current?.focus();
		else if (returning) opener.current?.focus();
	}, [asking, returning]);

	function confirm() {
		setError(null);
		start(async () => {
			const result = await cancelSelf(token);
			if (!result.ok) {
				setError(result.message);
				return;
			}
			router.refresh();
		});
	}

	return (
		<div className={styles.cancel}>
			{asking ? (
				<div className={styles.expand}>
					<div className={`${styles.expandInner} ${styles.cancelAsk}`}>
						<p className={styles.cancelQuestion} ref={question} tabIndex={-1}>
							{words.ask}
						</p>
						<div className={styles.cancelButtons}>
							<HoldButton
								className={styles.cancelConfirm}
								onConfirm={confirm}
								disabled={pending}
								busy={pending}
							>
								{pending
									? applying
										? "Withdrawing…"
										: "Cancelling…"
									: words.hold}
							</HoldButton>
							<button
								type="button"
								className={styles.cancelKeep}
								onClick={() => {
									setAsking(false);
									setReturning(true);
									setError(null);
								}}
								disabled={pending}
							>
								{words.keep}
							</button>
						</div>
					</div>
				</div>
			) : (
				<button
					type="button"
					ref={opener}
					className={styles.cancelOpen}
					onClick={() => setAsking(true)}
				>
					{words.open}
				</button>
			)}
			{error ? (
				<p className={styles.offerError} role="alert">
					{error}
				</p>
			) : null}
		</div>
	);
}
