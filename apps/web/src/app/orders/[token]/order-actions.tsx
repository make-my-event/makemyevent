"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";
import { openCheckout } from "@/app/event/[slug]/checkout";
import styles from "./order.module.css";

type Pay = { session: string; mode: "sandbox" | "production"; total: string };

function subscribeOnline(change: () => void) {
	window.addEventListener("online", change);
	window.addEventListener("offline", change);
	return () => {
		window.removeEventListener("online", change);
		window.removeEventListener("offline", change);
	};
}

function useOnline(): boolean {
	return useSyncExternalStore(
		subscribeOnline,
		() => navigator.onLine,
		() => true,
	);
}

/** Back to Cashfree's page for the same order: its place is still held. */
export function PayAgain({ session, mode, total }: Pay) {
	const [leaving, setLeaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const online = useOnline();
	return (
		<div className={styles.actions}>
			{error ? (
				<p className={styles.error} role="alert">
					{error}
				</p>
			) : null}
			{!online ? (
				<p className={styles.hint} role="status">
					You&rsquo;re offline. Paying needs a connection.
				</p>
			) : null}
			<button
				type="button"
				className={styles.primary}
				disabled={leaving || !online}
				aria-busy={leaving || undefined}
				onClick={() => {
					setLeaving(true);
					setError(null);
					openCheckout({ session, mode }).catch(() => {
						setLeaving(false);
						setError(
							"The payment page couldn't open. Check your connection and try again.",
						);
					});
				}}
			>
				{leaving ? "Opening payment…" : `Try again · ${total}`}
			</button>
		</div>
	);
}

const EVERY_MS = 3_000;
const FOR_MS = 2 * 60 * 1_000;

/**
 * Asks the server again every few seconds, for two minutes, until the
 * webhook has settled the order and the page changes. Then it stops and
 * says what happens next, with a way to pay if nothing was paid.
 */
export function StillChecking({ email, ...pay }: Pay & { email: string }) {
	const router = useRouter();
	const online = useOnline();
	const [gaveUp, setGaveUp] = useState(false);
	useEffect(() => {
		if (!online) return;
		const started = Date.now();
		const timer = window.setInterval(() => {
			if (Date.now() - started > FOR_MS) {
				window.clearInterval(timer);
				setGaveUp(true);
				return;
			}
			router.refresh();
		}, EVERY_MS);
		return () => window.clearInterval(timer);
	}, [router, online]);

	if (!online)
		return (
			<p className={styles.hint} role="status">
				You&rsquo;re offline. This page will check again once you&rsquo;re back
				online.
			</p>
		);
	if (!gaveUp)
		return (
			<p className={styles.hint} role="status" aria-live="polite">
				Checking with the bank…
			</p>
		);
	return (
		<div className={styles.actions}>
			<p className={styles.hint} role="status">
				We haven&rsquo;t heard from the bank yet. If money left your account,
				your pass will be emailed to {email} as soon as it&rsquo;s confirmed;
				you don&rsquo;t need to pay again. If you didn&rsquo;t finish paying:
			</p>
			<PayAgain {...pay} />
		</div>
	);
}
