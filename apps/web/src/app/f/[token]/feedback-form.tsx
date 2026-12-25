"use client";

import {
	FEEDBACK_COMMENT_MAX,
	FEEDBACK_LABELS,
} from "@makemyevent/core/post-event-email";
import { useId, useState, useTransition } from "react";
import { sendFeedback } from "./actions";
import styles from "./feedback.module.css";

type Answer = { rating: number; comment: string };

const count = new Intl.NumberFormat("en-IN");

/**
 * The guest's answer: five numbers and an optional comment. The number they
 * tapped in the email (or their saved answer) is picked to start with;
 * nothing is saved until Send.
 */
export function FeedbackFormView({
	token,
	eventTitle,
	guestName,
	saved,
	picked,
}: {
	token: string;
	eventTitle: string;
	guestName: string;
	saved: Answer | null;
	picked: number | null;
}) {
	const id = useId();
	const [rating, setRating] = useState<number | null>(
		picked ?? saved?.rating ?? null,
	);
	const [comment, setComment] = useState(saved?.comment ?? "");
	const [done, setDone] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [pending, start] = useTransition();

	if (done)
		return (
			<>
				<h1 className={styles.title}>Thank you, {guestName}</h1>
				<p className={styles.done} role="status">
					Your answer is saved: {rating} out of 5
					{comment.trim() ? ", with your comment" : ""}.
				</p>
				<p className={styles.body}>
					You can open this link again to change it.
				</p>
				<button
					type="button"
					className={styles.secondary}
					onClick={() => setDone(false)}
				>
					Change your answer
				</button>
			</>
		);

	const left = FEEDBACK_COMMENT_MAX - comment.length;
	return (
		<form
			className={styles.form}
			onSubmit={(e) => {
				e.preventDefault();
				if (rating === null) {
					setError("Choose a number from 1 to 5.");
					return;
				}
				start(async () => {
					setError(null);
					const result = await sendFeedback(token, { rating, comment });
					if (result.ok) setDone(true);
					else setError(result.message);
				});
			}}
		>
			<div className={styles.head}>
				<p className={styles.hello}>Hi {guestName},</p>
				<h1 className={styles.title}>How was {eventTitle}?</h1>
			</div>
			<fieldset className={styles.choices}>
				<legend className={styles.srOnly}>Your rating, from 1 to 5</legend>
				<div className={styles.scale}>
					{FEEDBACK_LABELS.map((label, i) => {
						const n = i + 1;
						return (
							<label key={label} className={styles.choice}>
								<input
									className={styles.radio}
									type="radio"
									name={`${id}-rating`}
									value={n}
									checked={rating === n}
									onChange={() => {
										setRating(n);
										setError(null);
									}}
								/>
								<span className={styles.number}>{n}</span>
								<span className={styles.label}>{label}</span>
							</label>
						);
					})}
				</div>
			</fieldset>

			<div className={styles.field}>
				<label className={styles.fieldLabel} htmlFor={`${id}-comment`}>
					Anything to add? <span className={styles.optional}>(optional)</span>
				</label>
				<textarea
					id={`${id}-comment`}
					className={styles.textarea}
					rows={4}
					maxLength={FEEDBACK_COMMENT_MAX}
					value={comment}
					onChange={(e) => setComment(e.target.value)}
					aria-describedby={`${id}-who ${id}-left`}
				/>
				<p className={styles.hint} id={`${id}-who`}>
					If you write a comment, the organizer sees your name with it. A rating
					on its own is anonymous.
				</p>
				<p className={styles.left} id={`${id}-left`} aria-live="polite">
					{left < 200 ? `${count.format(left)} characters left` : ""}
				</p>
			</div>

			{error ? (
				<p className={styles.error} role="alert">
					{error}
				</p>
			) : null}
			<button type="submit" className={styles.primary} disabled={pending}>
				{pending ? "Sending…" : saved ? "Save changes" : "Send"}
			</button>
		</form>
	);
}
