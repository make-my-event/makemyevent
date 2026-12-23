"use client";

import { useId, useState, useTransition } from "react";
import { setAskRating } from "./actions";
import styles from "./email-editor.module.css";

/**
 * The thank-you's "Ask for a rating" switch. Saves at once, as the shared
 * pick menu's choices do; the email beside it shows the fixed question
 * while it is on. Goes back if the save fails.
 */
export function RatingSwitch({
	eventId,
	on,
	onChange,
	sent,
}: {
	eventId: string;
	on: boolean;
	onChange: (on: boolean) => void;
	/** The email has gone: a change reaches only late check-ins. */
	sent: boolean;
}) {
	const id = useId();
	const [error, setError] = useState<string | null>(null);
	const [pending, start] = useTransition();

	return (
		<section className={styles.panel} aria-labelledby={`${id}-title`}>
			<div className={styles.switchRow}>
				<h3 className={styles.panelTitle} id={`${id}-title`}>
					Ask for a rating
				</h3>
				<button
					type="button"
					role="switch"
					aria-checked={on}
					aria-labelledby={`${id}-title`}
					aria-describedby={`${id}-note`}
					className={styles.switch}
					disabled={pending}
					onClick={() => {
						const next = !on;
						onChange(next);
						setError(null);
						start(async () => {
							const result = await setAskRating(eventId, next);
							if (!result.ok) {
								onChange(!next);
								setError(result.message);
							}
						});
					}}
				>
					<span className={styles.switchThumb} />
				</button>
			</div>
			<p className={styles.note} id={`${id}-note`}>
				{on
					? "Guests can rate it 1 to 5 and add a comment. Results show on Post Event → Feedback."
					: "Off. Turn it on to add a fixed 1 to 5 rating question under your message."}
				{sent ? " Emails already sent stay as they went." : ""}
			</p>
			{error ? (
				<p className={styles.error} role="alert">
					{error}
				</p>
			) : null}
		</section>
	);
}
