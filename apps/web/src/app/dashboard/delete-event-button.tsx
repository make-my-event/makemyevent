"use client";

import { useConfirmAccess } from "@/components/confirm-access";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { TrashIcon } from "@/components/icons";
import dialog from "./create-event.module.css";
import { deleteEvent } from "./delete-event-action";
import styles from "./events.module.css";
import { Popup } from "./popup";

/**
 * The card's bin. Deleting cannot be undone, so it asks first and says what
 * goes with the event; the destructive button is never the default.
 */
export function DeleteEventButton({
	eventId,
	title,
	guests = 0,
	labelled = false,
}: {
	eventId: string;
	title: string;
	/** Guests the team added while it was a draft: they go with it. */
	guests?: number;
	/**
	 * A labelled "Delete event" button, from inside the event (Overview),
	 * which goes back to the events list once it is gone. Without it, the
	 * card's bin on the list.
	 */
	labelled?: boolean;
}) {
	const router = useRouter();
	const [open, setOpen] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [pending, startTransition] = useTransition();
	const guard = useConfirmAccess();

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
					setOpen(true);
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
					“{title}” and its tickets, invites and team are deleted for good
					{guests > 0
						? `, with the ${guests === 1 ? "guest" : `${guests} guests`} you added`
						: ""}
					. This cannot be undone.
				</p>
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
						Cancel
					</button>
					<button
						type="button"
						className={`${dialog.secondary} ${dialog.discard}`}
						disabled={pending}
						aria-busy={pending || undefined}
						onClick={() =>
							startTransition(async () => {
								const result = await guard(() => deleteEvent(eventId));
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
