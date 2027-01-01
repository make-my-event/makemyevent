"use client";

import { useConfirmAccess } from "@/components/confirm-access";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { TrashIcon } from "@/components/icons";
import dialog from "./create-event.module.css";
import styles from "./events.module.css";
import { Popup } from "./popup";
import {
	type RemovalSummary,
	removalSummary,
	removeEvent,
} from "./remove-event-action";

const count = new Intl.NumberFormat("en-US");
const plural = (n: number, one: string, many: string) =>
	`${count.format(n)} ${n === 1 ? one : many}`;

/**
 * The card's bin, for an event that is over (completed, cancelled, or past
 * its end). Removing it erases its guests' data and can't be undone, so the
 * popup first counts exactly what goes, says what stays and why, and asks
 * for the event's name to be typed. Drafts use DeleteEventButton instead.
 */
export function RemoveEventButton({
	eventId,
	title,
	labelled = false,
}: {
	eventId: string;
	title: string;
	/**
	 * A labelled "Delete event" button, from inside the event (Overview),
	 * which goes back to the events list once it is gone. Without it, the
	 * card's bin on the list.
	 */
	labelled?: boolean;
}) {
	const router = useRouter();
	const id = useId();
	const [open, setOpen] = useState(false);
	const [summary, setSummary] = useState<RemovalSummary | null>(null);
	const [typed, setTyped] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [pending, startTransition] = useTransition();
	const guard = useConfirmAccess();
	const [loading, startLoading] = useTransition();

	const matches = typed.trim().toLowerCase() === title.trim().toLowerCase();
	const ready = summary?.ok === true && matches && !pending;

	return (
		<>
			<button
				type="button"
				className={
					labelled
						? `${dialog.secondary} ${dialog.discard} ${styles.labelledDelete}`
						: `${styles.action} ${styles.actionDestructive}`
				}
				aria-haspopup="dialog"
				title={labelled ? undefined : "Delete"}
				onClick={() => {
					setError(null);
					setTyped("");
					setSummary(null);
					setOpen(true);
					startLoading(async () => setSummary(await removalSummary(eventId)));
				}}
			>
				{labelled ? (
					<>
						<TrashIcon />
						Delete event
					</>
				) : (
					<>
						<span className={styles.srOnly}>Delete {title}</span>
						<TrashIcon />
					</>
				)}
			</button>
			<Popup
				open={open}
				onClose={() => setOpen(false)}
				title="Delete this event?"
			>
				<p className={dialog.lead}>
					“{title}” is removed for everyone: its page, its guest list and your
					dashboard. <strong>This can’t be undone.</strong>
				</p>

				{loading || !summary ? (
					<p className={dialog.lead} role="status">
						Counting what goes with it…
					</p>
				) : summary.ok ? (
					<>
						<div className={styles.removeBlock}>
							<p className={styles.removeHeading}>Deleted for good</p>
							<ul className={styles.removeList}>
								<li>
									{plural(
										summary.guests - summary.paidGuests,
										"guest",
										"guests",
									)}{" "}
									with their passes
								</li>
								<li>Every guest’s form answers</li>
								<li>{plural(summary.checkIns, "check-in", "check-ins")}</li>
								<li>
									{plural(summary.team, "team member", "team members")}, who
									lose access
								</li>
								<li>Invitations and the blocklist</li>
							</ul>
						</div>
						{summary.paidGuests > 0 ? (
							<div className={styles.removeBlock}>
								<p className={styles.removeHeading}>
									Kept, as the law requires
								</p>
								<p className={styles.removeText}>
									The {plural(summary.paidGuests, "paid order", "paid orders")}{" "}
									(buyer’s name, email, phone and amount) and their payment
									records stay for tax and accounting. Nobody can see them in
									the app.
								</p>
							</div>
						) : null}
						<div className={dialog.field}>
							<label className={dialog.label} htmlFor={`${id}name`}>
								Type the event’s name to confirm
							</label>
							<input
								id={`${id}name`}
								className={dialog.input}
								value={typed}
								onChange={(event) => setTyped(event.target.value)}
								placeholder={title}
								autoComplete="off"
								spellCheck={false}
								disabled={pending}
							/>
						</div>
					</>
				) : (
					<p className={styles.deleteError} role="alert">
						{summary.message}
					</p>
				)}

				{error ? (
					<p className={styles.deleteError} role="alert">
						{error}
					</p>
				) : null}
				<div className={dialog.actions}>
					<button
						type="button"
						className={dialog.secondary}
						onClick={() => setOpen(false)}
						disabled={pending}
					>
						Keep it
					</button>
					<button
						type="button"
						className={`${dialog.secondary} ${dialog.discard}`}
						disabled={!ready}
						aria-busy={pending || undefined}
						onClick={() =>
							startTransition(async () => {
								setError(null);
								const result = await guard(() => removeEvent(eventId));
								if (!result) return;
								if (result.ok) {
									setOpen(false);
									// Its own pages are gone: back to the list.
									if (labelled) router.replace("/dashboard");
								} else setError(result.message);
							})
						}
					>
						{pending ? "Deleting…" : "Delete event"}
					</button>
				</div>
			</Popup>
		</>
	);
}
