"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { DuplicateIcon } from "@/components/icons";
import dialog from "./create-event.module.css";
import {
	type DuplicatePreview,
	type DuplicateResult,
	duplicateEvent,
	duplicatePreview,
} from "./duplicate-event-action";
import styles from "./events.module.css";
import { Popup } from "./popup";

const count = new Intl.NumberFormat("en-US");
const plural = (n: number, one: string, many: string) =>
	`${count.format(n)} ${n === 1 ? one : many}`;

/**
 * The card's Duplicate, for the event's owner. Copying emails the team
 * their invitations, so it says what comes across and what doesn't before
 * making anything; then it opens the copy's Event Page to set its dates.
 */
export function DuplicateEventButton({
	eventId,
	title,
}: {
	eventId: string;
	title: string;
}) {
	const router = useRouter();
	const [open, setOpen] = useState(false);
	const [preview, setPreview] = useState<DuplicatePreview | null>(null);
	const [result, setResult] = useState<DuplicateResult | null>(null);
	const [pending, startTransition] = useTransition();
	const [loading, startLoading] = useTransition();

	const made = result?.ok ? result : null;
	const error = result && !result.ok ? result.message : null;

	return (
		<>
			<button
				type="button"
				className={`${styles.action} ${styles.actionOutlined}`}
				aria-haspopup="dialog"
				title="Duplicate"
				onClick={() => {
					setResult(null);
					setPreview(null);
					setOpen(true);
					startLoading(async () => setPreview(await duplicatePreview(eventId)));
				}}
			>
				<span className={styles.srOnly}>Duplicate {title}</span>
				<DuplicateIcon />
			</button>
			<Popup
				open={open}
				onClose={() => setOpen(false)}
				title={made ? "Copy made" : "Duplicate this event?"}
			>
				{made ? (
					<>
						<p className={dialog.lead}>
							The copy is a private draft. These team members weren't emailed;
							they are on its team, so share its dashboard link with them
							yourself:
						</p>
						<ul className={styles.removeList}>
							{made.unsent.map((miss) => (
								<li key={miss.email}>
									{miss.email}: {miss.reason}
								</li>
							))}
						</ul>
						<div className={dialog.actions}>
							<button
								type="button"
								className={dialog.primary}
								onClick={() => router.push(made.href)}
							>
								Open the copy
							</button>
						</div>
					</>
				) : (
					<>
						<p className={dialog.lead}>
							A new private draft called “Copy of {title}”, for you to set its
							dates and publish when ready.
						</p>

						{loading || !preview ? (
							<p className={dialog.lead} role="status">
								Looking at what comes across…
							</p>
						) : preview.ok ? (
							<>
								<div className={styles.removeBlock}>
									<p className={styles.removeHeading}>Copied</p>
									<ul className={styles.removeList}>
										<li>The event page: details, venue, images and links</li>
										<li>
											{plural(preview.tickets, "ticket", "tickets")}, with pass
											designs
										</li>
										<li>
											The registration form (
											{plural(preview.questions, "question", "questions")})
										</li>
										<li>Doors, door checks and groups</li>
										{preview.team > 0 ? (
											<li>
												{plural(preview.team, "team member", "team members")},
												each emailed a new invitation
											</li>
										) : null}
									</ul>
								</div>
								<div className={styles.removeBlock}>
									<p className={styles.removeHeading}>Not copied</p>
									<p className={styles.removeText}>
										Dates, guests, check-ins, ticket invitations and the
										blocklist.
									</p>
								</div>
							</>
						) : (
							<p className={styles.deleteError} role="alert">
								{preview.message}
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
								Cancel
							</button>
							<button
								type="button"
								className={dialog.primary}
								disabled={preview?.ok !== true || pending}
								aria-busy={pending || undefined}
								onClick={() =>
									startTransition(async () => {
										const outcome = await duplicateEvent(eventId);
										if (outcome.ok && outcome.unsent.length === 0)
											router.push(outcome.href);
										else setResult(outcome);
									})
								}
							>
								{pending ? "Duplicating…" : "Duplicate"}
							</button>
						</div>
					</>
				)}
			</Popup>
		</>
	);
}
