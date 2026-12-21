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
}: {
	token: string;
	/** On the waiting list, rather than holding a place. */
	waiting: boolean;
}) {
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
							{waiting
								? "Leave the waiting list? You'd lose your place in the queue."
								: "Cancel your place? Your pass stops working, and the place goes to someone else."}
						</p>
						<div className={styles.cancelButtons}>
							<HoldButton
								className={styles.cancelConfirm}
								onConfirm={confirm}
								disabled={pending}
								busy={pending}
							>
								{pending
									? "Cancelling…"
									: waiting
										? "Hold to leave the list"
										: "Hold to cancel my place"}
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
								{waiting ? "Stay on the list" : "Keep my place"}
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
					{waiting ? "Leave the waiting list" : "Cancel my place"}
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
