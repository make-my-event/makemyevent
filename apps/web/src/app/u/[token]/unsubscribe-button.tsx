"use client";

import { useState, useTransition } from "react";
import ui from "@/components/ui/ui.module.css";
import { unsubscribeMe } from "./actions";
import styles from "./unsubscribe.module.css";

export function UnsubscribeButton({ token }: { token: string }) {
	const [done, setDone] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [pending, start] = useTransition();

	if (done)
		return (
			<p className={styles.done} role="status">
				You're unsubscribed. You won't get emails like this from this event
				again.
			</p>
		);
	return (
		<>
			<button
				type="button"
				className={ui.primary}
				disabled={pending}
				onClick={() =>
					start(async () => {
						setError(null);
						const result = await unsubscribeMe(token);
						if (result.ok) setDone(true);
						else setError(result.message);
					})
				}
			>
				{pending ? "Unsubscribing…" : "Unsubscribe"}
			</button>
			{error ? (
				<p className={styles.error} role="alert">
					{error}
				</p>
			) : null}
		</>
	);
}
