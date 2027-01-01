"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { ChevronDownIcon } from "@/components/icons";
import { ownClose, useModalDialog } from "@/components/ui/use-modal-dialog";
import { useDisclosure } from "@/components/use-disclosure";
import { sendCancelNotices } from "./cancel-notices";
import { type EventStatus, setStatus } from "./publish-actions";
import type { PublishNeed } from "./publish-check";
import styles from "./publish-control.module.css";

const LABELS: Record<EventStatus, string> = {
	draft: "Draft",
	published: "Published",
	completed: "Completed",
	cancelled: "Cancelled",
};

const HINTS: Record<EventStatus, string> = {
	draft: "Only your team can see it",
	published: "Live: anyone with the link can register",
	completed: "Registration closed; the event is over",
	cancelled: "Final: guests are emailed",
};

/** The word that confirms cancelling, typed, so it is never a slip. */
const CONFIRM_WORD = "CANCEL";

/**
 * At the end of the event header, for those who manage the event:
 *
 *   [Preview ↗]  [● Draft ⌄]
 *
 * The status button opens the four statuses. A move the rules don't allow
 * now is shown but not pressable, with the reason in its place. Every move
 * asks first, in a dialog that says what will happen; the database has the
 * final say (20261204090000_event_status).
 *
 * Cancelling is final: it is typed to confirm, then the guests are emailed
 * in batches while the dialog counts them. If that stops part-way (the tab
 * closed, email not set up), the header offers to email the rest.
 */
export function StatusControl({
	eventId,
	slug,
	status,
	needs,
	address,
	hasGuests,
	endsAhead,
	guestsToTell,
	liveSubEvents = 0,
}: {
	eventId: string;
	slug: string;
	status: EventStatus;
	needs: PublishNeed[];
	/** The page's address without https://, e.g. makemyevent.org/event/slug. */
	address: string;
	/** Anyone holding or waiting for a place. */
	hasGuests: boolean;
	/** Whether the event's end is still ahead. */
	endsAhead: boolean;
	/** Guests not yet emailed that it is cancelled. */
	guestsToTell: number;
	/** Published sub-events, cancelled with it. */
	liveSubEvents?: number;
}) {
	const id = useId();
	const router = useRouter();
	const menu = useDisclosure();
	const [target, setTarget] = useState<EventStatus | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [serverNeeds, setServerNeeds] = useState<string[]>([]);
	const [typed, setTyped] = useState("");
	const [progress, setProgress] = useState<{
		sent: number;
		total: number;
	} | null>(null);
	const [pending, startTransition] = useTransition();
	const ref = useModalDialog(target !== null);
	const href = `/event/${encodeURIComponent(slug)}`;

	/** Why a move isn't possible now, or null when it is. */
	function blockedReason(to: EventStatus): string | null {
		if (to === status) return null;
		switch (to) {
			case "draft":
				if (status !== "published") return "Not possible from here";
				return hasGuests ? "People have registered" : null;
			case "published":
				if (status === "completed" && !endsAhead)
					return "Its end date has passed";
				return null;
			case "completed":
				return status === "published" ? null : "Publish it first";
			case "cancelled":
				return status === "draft" ? "A draft is deleted, not cancelled" : null;
		}
	}

	function choose(to: EventStatus) {
		menu.setOpen(false);
		if (to === status || blockedReason(to)) return;
		setError(null);
		setServerNeeds([]);
		setTyped("");
		setProgress(null);
		setTarget(to);
	}

	/**
	 * Emails the guests still to be told, ten at a time, counting as it goes:
	 * this event's, then each sub-event's cancelled with it.
	 */
	async function tellGuests(ids: readonly string[]): Promise<boolean> {
		const rest =
			ids.length > 1
				? "The events are cancelled; you can email the rest from each event’s header."
				: "The event is cancelled; you can email the rest from the header.";
		let sent = 0;
		setProgress({ sent, total: guestsToTell });
		for (const id of ids) {
			for (;;) {
				const result = await sendCancelNotices(id);
				if (!result.ok) {
					setError(`${result.message} ${rest}`);
					return false;
				}
				sent += result.sent;
				setProgress({ sent, total: sent + result.remaining });
				if (result.remaining === 0) break;
				if (result.sent === 0) {
					const why = result.failed[0]?.reason ?? "Sending failed.";
					setError(`${why} ${rest}`);
					return false;
				}
			}
		}
		return true;
	}

	function confirm() {
		if (!target) return;
		const to = target;
		setError(null);
		setServerNeeds([]);
		startTransition(async () => {
			let alsoCancelled: string[] = [];
			if (to !== status) {
				const result = await setStatus(eventId, to);
				if (!result.ok) {
					setError(result.message);
					setServerNeeds(result.needs ?? []);
					return;
				}
				alsoCancelled = result.alsoCancelled ?? [];
			}
			if (
				to === "cancelled" &&
				!(await tellGuests([eventId, ...alsoCancelled]))
			) {
				router.refresh();
				return;
			}
			setTarget(null);
			router.refresh();
		});
	}

	const blockedPublish =
		target === "published" && status === "draft" && needs.length > 0;
	const cancelling = target === "cancelled";
	const resending = cancelling && status === "cancelled";
	const canConfirm =
		!pending &&
		!blockedPublish &&
		(!cancelling || resending || typed.trim().toUpperCase() === CONFIRM_WORD);

	return (
		<div className={styles.control}>
			<Link
				className={styles.secondary}
				href={href}
				target="_blank"
				rel="noopener"
			>
				{status === "draft" ? "Preview" : "View page"}
				<span className={styles.srOnly}> (opens in a new tab)</span>
				<span aria-hidden="true"> ↗</span>
			</Link>

			{status === "cancelled" ? (
				guestsToTell > 0 ? (
					<button
						type="button"
						className={styles.secondary}
						onClick={() => {
							setError(null);
							setProgress(null);
							setTarget("cancelled");
						}}
					>
						Email the rest ({guestsToTell})
					</button>
				) : null
			) : (
				<div className={styles.menuWrap} ref={menu.wrapRef}>
					<button
						type="button"
						ref={menu.buttonRef}
						className={styles.secondary}
						aria-expanded={menu.open}
						aria-controls={`${id}menu`}
						onClick={() => menu.setOpen((open) => !open)}
					>
						<span className={styles.srOnly}>Status: </span>
						<span
							className={styles.buttonDot}
							data-status={status}
							aria-hidden="true"
						/>
						{/* The state it is in, as for every status; Publish is the
						    next row in the list it opens. */}
						{LABELS[status]}
						<ChevronDownIcon className={styles.chevron} />
					</button>
					<div className={styles.menu} id={`${id}menu`} hidden={!menu.open}>
						<p className={styles.menuLabel}>Status</p>
						{(Object.keys(LABELS) as EventStatus[]).map((value) => {
							const current = value === status;
							const reason = blockedReason(value);
							return (
								<button
									key={value}
									type="button"
									className={styles.menuItem}
									data-status={value}
									aria-current={current ? "true" : undefined}
									aria-disabled={reason ? "true" : undefined}
									onClick={() => choose(value)}
								>
									<span className={styles.menuDot} aria-hidden="true" />
									<span className={styles.menuText}>
										<span className={styles.menuName}>
											{LABELS[value]}
											{current ? (
												<span className={styles.srOnly}>, current</span>
											) : null}
										</span>
										<span className={styles.menuHint}>
											{reason ?? HINTS[value]}
										</span>
									</span>
									{current ? <Tick /> : null}
								</button>
							);
						})}
					</div>
				</div>
			)}

			<dialog
				ref={ref}
				className={styles.dialog}
				aria-labelledby={`${id}title`}
				aria-describedby={`${id}lead`}
				onClose={ownClose(() => {
					setTarget(null);
					if (progress) router.refresh();
				})}
			>
				{target ? (
					<>
						<div className={styles.body}>
							<h2 className={styles.title} id={`${id}title`}>
								{TITLES[resending ? "resend" : moveKey(status, target)]}
							</h2>
							<p className={styles.lead} id={`${id}lead`}>
								{resending ? (
									<>
										{guestsToTell}{" "}
										{guestsToTell === 1 ? "guest hasn’t" : "guests haven’t"}{" "}
										been told yet that it is cancelled.
									</>
								) : (
									<Lead
										move={moveKey(status, target)}
										address={address}
										guests={guestsToTell}
										subEvents={liveSubEvents}
									/>
								)}
							</p>

							{blockedPublish ? (
								<div className={styles.needs}>
									<p className={styles.needsTitle}>Before it can go live:</p>
									<ul className={styles.needList}>
										{needs.map((need) => (
											<li key={need.key} className={styles.need}>
												<span>{need.text}</span>
												<Link
													className={styles.fix}
													href={`/dashboard/${encodeURIComponent(slug)}/${need.section}`}
													onClick={() => setTarget(null)}
												>
													{need.section === "edit"
														? "Event page"
														: "Form builder"}
												</Link>
											</li>
										))}
									</ul>
								</div>
							) : null}

							{cancelling && !resending && !progress ? (
								<div className={styles.confirmField}>
									<label htmlFor={`${id}confirm`}>
										Type <strong>{CONFIRM_WORD}</strong> to confirm
									</label>
									<input
										id={`${id}confirm`}
										className={styles.input}
										value={typed}
										onChange={(event) => setTyped(event.target.value)}
										autoComplete="off"
										spellCheck={false}
										disabled={pending}
									/>
								</div>
							) : null}

							{progress ? (
								<p className={styles.progress} role="status">
									{progress.sent === progress.total && !pending
										? `Emailed ${progress.sent} ${progress.sent === 1 ? "guest" : "guests"}.`
										: `Emailing guests… ${progress.sent} of ${progress.total}`}
								</p>
							) : null}

							{error ? (
								<div className={styles.error} role="alert">
									<p>{error}</p>
									{serverNeeds.length > 0 ? (
										<ul>
											{serverNeeds.map((text) => (
												<li key={text}>{text}</li>
											))}
										</ul>
									) : null}
								</div>
							) : null}
						</div>
						<div className={styles.actions}>
							<button
								type="button"
								className={styles.secondary}
								onClick={() => ref.current?.close()}
								disabled={pending && progress !== null}
							>
								{progress || (status === "cancelled" && error)
									? "Close"
									: cancelling
										? "Keep the event"
										: "Cancel"}
							</button>
							{progress && !pending ? null : (
								<button
									type="button"
									className={cancelling ? styles.danger : styles.primary}
									disabled={!canConfirm}
									aria-disabled={!canConfirm}
									onClick={confirm}
								>
									{pending
										? "Working…"
										: resending
											? `Email ${guestsToTell} ${guestsToTell === 1 ? "guest" : "guests"}`
											: ACTIONS[moveKey(status, target)]}
								</button>
							)}
						</div>
					</>
				) : null}
			</dialog>
		</div>
	);
}

type Move = "publish" | "reopen" | "unpublish" | "complete" | "cancel";

function moveKey(from: EventStatus, to: EventStatus): Move {
	if (to === "published") return from === "completed" ? "reopen" : "publish";
	if (to === "draft") return "unpublish";
	if (to === "completed") return "complete";
	return "cancel";
}

const TITLES: Record<Move | "resend", string> = {
	publish: "Publish this event?",
	reopen: "Reopen this event?",
	unpublish: "Move it back to a draft?",
	complete: "Mark it as completed?",
	cancel: "Cancel this event?",
	resend: "Email the rest of the guests?",
};

const ACTIONS: Record<Move, string> = {
	publish: "Publish",
	reopen: "Reopen",
	unpublish: "Move to draft",
	complete: "Mark as completed",
	cancel: "Cancel event",
};

function Lead({
	move,
	address,
	guests,
	subEvents,
}: {
	move: Move;
	address: string;
	guests: number;
	subEvents: number;
}) {
	switch (move) {
		case "publish":
			return (
				<>
					Its page goes live at{" "}
					<span className={styles.address}>{address}</span>. Anyone with the
					link can see it and register.
				</>
			);
		case "reopen":
			return (
				<>
					It goes back to Published, and registration opens again as its
					settings allow.
				</>
			);
		case "unpublish":
			return <>Its page goes back to a draft only your team can see.</>;
		case "complete":
			return (
				<>
					Registration closes and it moves to Completed. Passes still work at
					the door. You can reopen it until its end date.
				</>
			);
		case "cancel":
			return (
				<>
					This can’t be undone. Its page says it is cancelled, nobody new can
					register, and passes stop working at the door.{" "}
					{guests > 0 ? (
						<>
							{guests} {guests === 1 ? "guest is" : "guests are"} emailed.
							Anyone who paid is asked to contact you or your admins for a
							refund: refunds aren’t made in the app yet.
						</>
					) : (
						<>Nobody has registered, so nobody is emailed.</>
					)}
					{subEvents > 0 ? (
						<>
							{" "}
							{subEvents === 1
								? "Its published sub-event is cancelled too, and anyone registered in it is emailed."
								: `Its ${subEvents} published sub-events are cancelled too, and anyone registered in them is emailed.`}
						</>
					) : null}
				</>
			);
	}
}

function Tick() {
	return (
		<svg
			className={styles.tick}
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<path d="m20 6-11 11-5-5" />
		</svg>
	);
}
