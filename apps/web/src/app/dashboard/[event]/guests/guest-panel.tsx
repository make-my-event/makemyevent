"use client";

import {
	goodieAmount,
	guestInitials,
	REVIEW_REASON_MAX,
} from "@makemyevent/core";
import { useEffect, useId, useState, useTransition } from "react";
import { IconSwap } from "@/components/icon-swap";
import {
	CloseIcon,
	CopyIcon,
	DownloadIcon,
	EditIcon,
	MailIcon,
	QrIcon,
	RightIcon,
	TickIcon,
	TrashIcon,
	UndoIcon,
} from "@/components/icons";
import {
	isBackdropClick,
	ownClose,
	useModalDialog,
} from "@/components/ui/use-modal-dialog";
import { undoHandout } from "../goodies/actions";
import { exactTime } from "../overview/time-ago";
import { Popup } from "../../popup";
import { checkIn, type GuestDetail, getGuest, undoCheckIn } from "./actions";
import { moveGuestGroup } from "./groups/actions";
import { offerPlace, setCancelled } from "./guest-writes";
import { offerAgain, type ReviewDecision, reviewGuest } from "./review-actions";
import { getPass, type PassView, sendPasses } from "./passes";
import styles from "./guests.module.css";
import { knownDoor } from "../scan-qr/door-memory";
import { IconButton } from "@/components/ui/icon-button";
import { useCopy } from "@/components/ui/use-copy";

/** A file's size as people say it: 640 KB, 1.2 MB. */
function fileSize(bytes: number): string {
	if (bytes < 1048576) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
	return `${(bytes / 1048576).toFixed(1)} MB`;
}

/** A quoted reason, with a full stop after it unless it ends in one. */
function quoted(reason: string): string {
	return /[.!?…]$/.test(reason) ? `“${reason}”` : `“${reason}”.`;
}

const SOURCE: Record<string, string> = {
	self: "Registered",
	invite: "Invited",
	bulk: "Imported",
};

/**
 * One guest, in a panel at the side of the list: their ticket and its
 * code, when they registered, whether they're in, and every answer to the
 * form. ‹ and › step through the guests on this page.
 *
 * A modal <dialog>: focus stays in it, Escape closes it, and focus goes
 * back to the guest's name in the list.
 */
export function GuestPanel({
	eventId,
	openId,
	order,
	timeZone,
	canManage,
	groups,
	onOpen,
	onEdit,
	onChanged,
}: {
	eventId: string;
	openId: string | null;
	/** The guests on this page, in order, for ‹ and ›. */
	order: string[];
	timeZone: string | null;
	/** Owner, admin or organizer: may edit, cancel and restore. */
	canManage: boolean;
	/** Group Guests on: the groups in order, named; null while off. */
	groups: { id: string; name: string }[] | null;
	onOpen: (id: string | null) => void;
	/** Opens Edit submission for this guest. */
	onEdit: (id: string) => void;
	/** After a check-in, so the list behind shows it. */
	onChanged: () => void;
}) {
	const id = useId();
	const ref = useModalDialog(openId !== null);
	const [guest, setGuest] = useState<GuestDetail | null>(null);
	const [state, setState] = useState<
		"loading" | "ready" | "missing" | "failed"
	>("loading");
	const [error, setError] = useState<string | null>(null);
	const { copiedKey: copied, copy } = useCopy();
	// Each action has its own busy state, so a button only says it is working
	// when it is the one at work; any of them busy holds the others back.
	const [checking, startCheck] = useTransition();
	const [mailing, startMail] = useTransition();
	const [cancelling, startCancel] = useTransition();
	const [moving, startMove] = useTransition();
	const [takingBack, startTakeBack] = useTransition();
	const pending = checking || mailing || cancelling || moving || takingBack;
	// Moving to another group: where to, and what happened.
	const [moveTo, setMoveTo] = useState("");
	const [moved, setMoved] = useState<{
		tone: "ok" | "error";
		text: string;
	} | null>(null);
	const [reload, setReload] = useState(0);
	const [confirmCancel, setConfirmCancel] = useState(false);
	// Cancelling: email the guest (on by default), with an optional note.
	const [tellGuest, setTellGuest] = useState(true);
	const [cancelNote, setCancelNote] = useState("");
	const [restoreFull, setRestoreFull] = useState<string | null>(null);
	// Rejecting an application: an optional reason, and whether they may
	// change their answers and apply again.
	const [confirmReject, setConfirmReject] = useState(false);
	const [rejectReason, setRejectReason] = useState("");
	const [allowResubmit, setAllowResubmit] = useState(false);
	const [pass, setPass] = useState<PassView | "loading" | null>(null);
	const [mail, setMail] = useState<{
		tone: "ok" | "error";
		text: string;
	} | null>(null);

	// The guest, fresh each time one is opened. A slower answer for a guest
	// already left behind is dropped.
	// biome-ignore lint/correctness/useExhaustiveDependencies: reload asks again on purpose
	useEffect(() => {
		if (!openId) return;
		let current = true;
		setState((s) => (guest?.id === openId ? s : "loading"));
		setError(null);
		getGuest(eventId, openId)
			.then((found) => {
				if (!current) return;
				setGuest(found);
				setState(found ? "ready" : "missing");
			})
			.catch(() => current && setState("failed"));
		return () => {
			current = false;
		};
	}, [eventId, openId, reload]);

	// An email result belongs to the guest it was sent to: kept through the
	// refresh that follows sending, cleared when another guest opens.
	// biome-ignore lint/correctness/useExhaustiveDependencies: openId is the trigger
	useEffect(() => {
		setMail(null);
		setMoved(null);
		setMoveTo("");
	}, [openId]);

	const at = openId ? order.indexOf(openId) : -1;
	const previous = at > 0 ? order[at - 1] : undefined;
	const next = at >= 0 && at < order.length - 1 ? order[at + 1] : undefined;
	const shown = state === "ready" && guest?.id === openId ? guest : null;
	const checkedIn = shown ? shown.checkIns.length > 0 : false;

	function toggleCheckIn() {
		if (!shown) return;
		startCheck(async () => {
			const result = checkedIn
				? await undoCheckIn(eventId, shown.id)
				: await checkIn(eventId, shown.id, knownDoor(eventId));
			if (!result.ok) {
				setError(result.message);
				return;
			}
			setReload((n) => n + 1);
			onChanged();
		});
	}

	function moveGroup() {
		if (!shown || !moveTo) return;
		const to = moveTo;
		startMove(async () => {
			const result = await moveGuestGroup(eventId, shown.id, to);
			if (!result.ok) {
				setMoved({ tone: "error", text: result.message });
				return;
			}
			setMoved({
				tone: "ok",
				text:
					to === "auto"
						? "Placed automatically again."
						: to === "out"
							? "Taken out of every group."
							: `Moved to ${groups?.find((g) => g.id === to)?.name ?? "the group"}.`,
			});
			setMoveTo("");
			setReload((n) => n + 1);
			onChanged();
		});
	}

	function openPass() {
		if (!shown) return;
		setPass("loading");
		getPass(eventId, shown.id)
			.then(setPass)
			.catch(() =>
				setPass({
					ok: false,
					message: "Couldn’t load the pass. Check your connection.",
				}),
			);
	}

	function emailPass() {
		if (!shown) return;
		setMail(null);
		startMail(async () => {
			const result = await sendPasses(eventId, [shown.id]);
			if (!result.ok) {
				setMail({ tone: "error", text: result.message });
				return;
			}
			const why = result.skipped[0]?.reason ?? result.failed[0]?.reason;
			setMail(
				result.sent > 0
					? { tone: "ok", text: `Pass emailed to ${shown.email}.` }
					: { tone: "error", text: why ? `Not sent: ${why}.` : "Not sent." },
			);
			setReload((n) => n + 1);
		});
	}

	function offer() {
		if (!shown) return;
		startCancel(async () => {
			const result = await offerPlace(eventId, shown.id);
			if (!result.ok) {
				setError(result.message);
				return;
			}
			setError(null);
			setReload((n) => n + 1);
			onChanged();
		});
	}

	/** Accept or reject their application; a note if the email didn't go. */
	function review(decision: ReviewDecision) {
		if (!shown) return;
		startCancel(async () => {
			const result = await reviewGuest(eventId, shown.id, decision);
			setConfirmReject(false);
			if (!result.ok) {
				setError(result.message);
				return;
			}
			setError(result.emailNote ?? null);
			setRejectReason("");
			setAllowResubmit(false);
			setReload((n) => n + 1);
			onChanged();
		});
	}

	/** Accepted, didn't pay in time: hold their place again. */
	function offerAcceptedAgain() {
		if (!shown) return;
		startCancel(async () => {
			const result = await offerAgain(eventId, shown.id);
			if (!result.ok) {
				setError(result.message);
				return;
			}
			setError(result.emailNote ?? null);
			setReload((n) => n + 1);
			onChanged();
		});
	}

	function changeCancelled(cancelled: boolean, force = false) {
		if (!shown) return;
		startCancel(async () => {
			const result = await setCancelled(eventId, shown.id, cancelled, force, {
				email: tellGuest,
				message: cancelNote,
			});
			setConfirmCancel(false);
			if (!result.ok) {
				if (result.confirm) setRestoreFull(result.message);
				else setError(result.message);
				return;
			}
			if (result.emailNote) setError(result.emailNote);
			setCancelNote("");
			setRestoreFull(null);
			setReload((n) => n + 1);
			onChanged();
		});
	}

	return (
		<dialog
			ref={ref}
			className={styles.panel}
			aria-labelledby={`${id}title`}
			onClose={ownClose(() => onOpen(null))}
			// Nothing to lose here, so a press outside the panel closes it.
			onClick={(event) => {
				if (isBackdropClick(event)) ref.current?.close();
			}}
			onKeyDown={(event) => {
				// ‹ and › from the keyboard too, unless typing somewhere.
				if (event.target instanceof HTMLInputElement) return;
				if (event.key === "ArrowLeft" && previous) onOpen(previous);
				if (event.key === "ArrowRight" && next) onOpen(next);
			}}
		>
			<div className={styles.panelInner}>
				<header className={styles.panelHead}>
					<h3 className={styles.panelTitle} id={`${id}title`}>
						Guest
						{at >= 0 ? (
							<span className={styles.panelPlace}>
								{at + 1} of {order.length}
							</span>
						) : null}
					</h3>
					<div className={styles.panelNav}>
						<IconButton
							label="Previous guest"
							tipSide="below"
							disabled={!previous}
							onClick={() => previous && onOpen(previous)}
						>
							<RightIcon className={styles.flip} />
						</IconButton>
						<IconButton
							label="Next guest"
							tipSide="below"
							disabled={!next}
							onClick={() => next && onOpen(next)}
						>
							<RightIcon />
						</IconButton>
						<IconButton
							label="Close"
							tipSide="below"
							tipAlign="end"
							onClick={() => ref.current?.close()}
						>
							<CloseIcon />
						</IconButton>
					</div>
				</header>

				{state === "missing" ? (
					<p className={styles.panelNote}>
						This guest is no longer on the list. They may have been removed.
					</p>
				) : state === "failed" ? (
					<p className={styles.panelNote}>
						Couldn’t load this guest. Check your connection, then{" "}
						<button
							type="button"
							className={styles.inline}
							onClick={() => setReload((n) => n + 1)}
						>
							try again
						</button>
						.
					</p>
				) : !shown ? (
					<PanelSkeleton />
				) : (
					<div className={styles.panelBody} aria-busy={pending || undefined}>
						<div className={styles.person}>
							<span className={styles.avatarLarge} aria-hidden="true">
								{guestInitials(shown.name)}
							</span>
							<div className={styles.personText}>
								<p className={styles.personName}>{shown.name}</p>
								<p className={styles.personEmail}>{shown.email}</p>
							</div>
						</div>

						<dl className={styles.facts}>
							<div className={styles.fact}>
								<dt>Ticket</dt>
								<dd>{shown.ticketName}</dd>
							</div>
							<div className={styles.fact}>
								<dt>Ticket code</dt>
								<dd>
									<button
										type="button"
										className={styles.code}
										onClick={() => copy(shown.ticketCode, "code")}
									>
										{shown.ticketCode}
										<IconSwap
											swapped={copied === "code"}
											from={<CopyIcon />}
											to={<TickIcon />}
										/>
										<span className={styles.srOnly}>
											{copied === "code" ? "Copied" : "Copy"}
										</span>
									</button>
								</dd>
							</div>
							<div className={styles.fact}>
								<dt>Registered</dt>
								<dd>{exactTime(new Date(shown.registeredAt), timeZone)}</dd>
							</div>
							<div className={styles.fact}>
								<dt>Joined by</dt>
								<dd>
									{SOURCE[shown.source] ?? "Registered"}
									{shown.invitedBy ? ` by ${shown.invitedBy}` : ""}
								</dd>
							</div>
							{shown.team ? (
								<div className={styles.fact}>
									<dt>Team</dt>
									<dd>{shown.team}</dd>
								</div>
							) : null}
							{shown.transferredFrom ? (
								<div className={styles.fact}>
									<dt>Transferred from</dt>
									<dd>{shown.transferredFrom}</dd>
								</div>
							) : null}
							{shown.booking ? (
								<div className={styles.fact}>
									<dt>Booking</dt>
									<dd>{shown.booking}</dd>
								</div>
							) : null}
							{shown.payment ? (
								<div className={styles.fact}>
									<dt>Payment</dt>
									<dd>{shown.payment}</dd>
								</div>
							) : null}
							{shown.refund ? (
								<div className={styles.fact}>
									<dt>Refund</dt>
									<dd>{shown.refund}</dd>
								</div>
							) : null}
							{groups && shown.group ? (
								<div className={styles.fact}>
									<dt>Group</dt>
									<dd>
										{shown.group.id
											? (groups.find((g) => g.id === shown.group?.id)?.name ??
												"A group")
											: shown.group.pinned
												? "Kept out of groups"
												: "Not placed yet"}
										{shown.group.pinned && shown.group.id ? (
											<span className={styles.factNote}> · moved by hand</span>
										) : null}
									</dd>
								</div>
							) : null}
						</dl>

						{canManage && groups && shown.group ? (
							<div className={styles.groupMove}>
								<label className={styles.groupMoveField}>
									<span className={styles.groupMoveLabel}>Move to</span>
									<select
										className={styles.select}
										value={moveTo}
										disabled={pending}
										onChange={(event) => {
											setMoveTo(event.target.value);
											setMoved(null);
										}}
									>
										<option value="">Choose a group</option>
										{groups
											.filter((g) => g.id !== shown.group?.id)
											.map((g) => (
												<option key={g.id} value={g.id}>
													{g.name}
												</option>
											))}
										{shown.group.id || !shown.group.pinned ? (
											<option value="out">Out of every group</option>
										) : null}
										{shown.group.pinned ? (
											<option value="auto">Place automatically</option>
										) : null}
									</select>
								</label>
								<button
									type="button"
									className={styles.secondary}
									disabled={pending || !moveTo}
									aria-busy={moving || undefined}
									onClick={moveGroup}
								>
									{moving ? "Moving…" : "Move"}
								</button>
								<p
									className={styles.groupMoveNote}
									data-tone={moved?.tone}
									role="status"
								>
									{moved?.text ?? ""}
								</p>
							</div>
						) : null}

						<div className={styles.checkState} data-in={checkedIn || undefined}>
							{checkedIn ? (
								<>
									<p className={styles.checkLine}>
										<TickIcon /> Checked in
									</p>
									<ul className={styles.checkList}>
										{shown.checkIns.map((c) => (
											<li key={c.at}>
												{exactTime(new Date(c.at), timeZone)}
												{c.by ? `, by ${c.by}` : ""}
												{c.door ? `, at ${c.door}` : ""}
												{c.addedAt
													? `. Added later, ${exactTime(new Date(c.addedAt), timeZone)}`
													: ""}
												{c.outAt
													? `. Out since ${exactTime(new Date(c.outAt), timeZone)}`
													: ""}
											</li>
										))}
									</ul>
								</>
							) : (
								<p className={styles.checkLine}>Not checked in</p>
							)}
						</div>

						{shown.goodies.length > 0 ? (
							<div className={styles.goodies}>
								<p className={styles.goodiesTitle}>Goodies</p>
								<ul className={styles.goodiesList}>
									{shown.goodies.map((h) => (
										<li key={h.id} className={styles.goodiesRow}>
											<span className={styles.goodiesText}>
												<span className={styles.goodiesName}>
													{goodieAmount(h.name, h.units)}
												</span>
												<span className={styles.goodiesMeta}>
													{exactTime(new Date(h.at), timeZone)}
													{h.by ? `, by ${h.by}` : ""}
												</span>
											</span>
											<IconButton
												look="quiet"
												label={`Take back ${h.name}`}
												tip="Take back"
												tipAlign="end"
												disabled={pending}
												onClick={() =>
													startTakeBack(async () => {
														const result = await undoHandout(eventId, h.id);
														if (result.ok) setReload((n) => n + 1);
														else setError(result.message);
													})
												}
											>
												<UndoIcon />
											</IconButton>
										</li>
									))}
								</ul>
							</div>
						) : null}

						{error ? (
							<p className={styles.panelError} role="alert">
								{error}
							</p>
						) : null}

						<div className={styles.panelActions}>
							<button
								type="button"
								className={checkedIn ? styles.secondary : styles.primary}
								disabled={pending || shown.status !== "confirmed"}
								aria-busy={checking || undefined}
								onClick={toggleCheckIn}
							>
								{checkedIn ? <UndoIcon /> : <TickIcon />}
								{checking
									? "Saving…"
									: checkedIn
										? "Undo check-in"
										: "Check in"}
							</button>
							<button
								type="button"
								className={styles.secondary}
								disabled={shown.status !== "confirmed"}
								onClick={openPass}
							>
								<QrIcon /> View pass
							</button>
						</div>
						{shown.status === "pending" ? (
							<p className={styles.panelNote}>
								Waiting for your approval. They hold no place until you accept
								{shown.paidTicket
									? ", and then pay for it through the link they’re sent."
									: "; then their pass is emailed."}
							</p>
						) : null}
						{shown.rejection ? (
							<p className={styles.cancelledNote}>
								Rejected
								{shown.rejection.reason
									? `: ${quoted(shown.rejection.reason)}`
									: ", with no reason given."}{" "}
								{shown.rejection.resubmit
									? "They can change their answers and apply again."
									: "They can’t apply again."}
							</p>
						) : null}
						{shown.status === "waitlisted" && shown.approved ? (
							<p className={styles.panelNote}>
								{shown.offer && !shown.offer.lapsed
									? `Accepted. Their place is held until ${exactTime(new Date(shown.offer.until), timeZone)} while they pay${shown.offer.sent ? "; the link to pay was emailed." : "."}`
									: `Accepted, but they didn’t pay by ${shown.offer ? exactTime(new Date(shown.offer.until), timeZone) : "the deadline"}. Hold their place again to send a new link.`}
							</p>
						) : shown.status === "waitlisted" ? (
							<p className={styles.panelNote}>
								{shown.offer && !shown.offer.lapsed
									? `Offered a place, held for them until ${exactTime(new Date(shown.offer.until), timeZone)}${shown.offer.sent ? "; the offer was emailed." : ". Emailing the offer…"}`
									: shown.offer
										? `Offered a place, not claimed by ${exactTime(new Date(shown.offer.until), timeZone)}. They’re still waiting; offer it again if you like.`
										: "On the waiting list: they can be checked in once they have a place."}
							</p>
						) : null}

						{shown.status === "cancelled" ? (
							<p className={styles.cancelledNote}>
								Cancelled. They hold no place and aren’t counted; their answers
								are kept.
							</p>
						) : null}

						<section
							className={styles.answers}
							aria-labelledby={`${id}answers`}
						>
							<h4 className={styles.answersTitle} id={`${id}answers`}>
								Answers
							</h4>
							{shown.answers.length === 0 ? (
								<p className={styles.panelNote}>
									The form asks nothing beyond name and email.
								</p>
							) : (
								<dl className={styles.answerList}>
									{shown.answers.map((answer) => (
										<div key={answer.id} className={styles.answer}>
											<dt>
												{answer.label}
												{answer.removed ? (
													<span className={styles.removed}>
														{" "}
														(no longer on the form)
													</span>
												) : null}
											</dt>
											<dd>
												{answer.file ? (
													<a
														className={styles.fileAnswer}
														href={`/api/form-files/${answer.file.id}`}
														target="_blank"
														rel="noopener"
													>
														<DownloadIcon />
														<span className={styles.fileName}>
															{answer.text}
														</span>
														<span className={styles.fileSize}>
															{fileSize(answer.file.bytes)}
														</span>
														<span className={styles.srOnly}>
															, download (opens in a new tab)
														</span>
													</a>
												) : answer.text ? (
													<button
														type="button"
														className={styles.copyAnswer}
														onClick={() => copy(answer.text, answer.id)}
													>
														{answer.text}
														<span
															className={styles.copyHint}
															aria-hidden="true"
														>
															{copied === answer.id ? "Copied" : "Copy"}
														</span>
														<span className={styles.srOnly}>
															{copied === answer.id ? ", copied" : ", copy"}
														</span>
													</button>
												) : (
													<span className={styles.none}>Not answered</span>
												)}
											</dd>
										</div>
									))}
								</dl>
							)}
						</section>

						{shown.reviews.length > 0 ? (
							<section
								className={styles.answers}
								aria-labelledby={`${id}reviews`}
							>
								<h4 className={styles.answersTitle} id={`${id}reviews`}>
									Application
								</h4>
								<ol className={styles.reviewList}>
									{shown.reviews.map((r) => (
										<li
											key={`${r.decision}${r.at}`}
											className={styles.reviewItem}
										>
											<span>
												{r.decision === "accepted"
													? `Accepted${r.by ? ` by ${r.by}` : ""}`
													: r.decision === "rejected"
														? `Rejected${r.by ? ` by ${r.by}` : ""}${r.reason ? `: ${quoted(r.reason)}` : ""}${r.resubmit ? `${r.reason ? "" : "."} Allowed to apply again.` : ""}`
														: "Changed their answers and applied again"}
											</span>
											<time className={styles.reviewWhen} dateTime={r.at}>
												{exactTime(new Date(r.at), timeZone)}
											</time>
										</li>
									))}
								</ol>
							</section>
						) : null}

						{mail ? (
							<p
								className={styles.mailNote}
								data-tone={mail.tone}
								role="status"
							>
								{mail.text}
							</p>
						) : shown.ticketSentAt ? (
							<p className={styles.mailNote}>
								Pass last emailed{" "}
								{exactTime(new Date(shown.ticketSentAt), timeZone)}
							</p>
						) : null}

						{canManage ? (
							<div className={styles.manage}>
								{shown.status === "pending" || shown.status === "rejected" ? (
									<>
										<button
											type="button"
											className={
												shown.status === "pending"
													? styles.primary
													: styles.secondary
											}
											disabled={pending}
											aria-busy={cancelling || undefined}
											onClick={() => review({ accept: true })}
										>
											<TickIcon />
											{shown.status === "rejected"
												? "Accept after all"
												: shown.paidTicket
													? "Accept, send link to pay"
													: "Accept"}
										</button>
										{shown.status === "pending" ? (
											<button
												type="button"
												className={styles.secondary}
												disabled={pending}
												onClick={() => {
													setRejectReason("");
													setAllowResubmit(false);
													setConfirmReject(true);
												}}
											>
												<CloseIcon /> Reject
											</button>
										) : null}
									</>
								) : shown.status !== "confirmed" ? (
									<>
										<button
											type="button"
											className={
												shown.status === "waitlisted"
													? styles.primary
													: styles.secondary
											}
											disabled={pending}
											onClick={() => changeCancelled(false)}
										>
											{shown.status === "waitlisted"
												? "Give them a place"
												: "Restore their place"}
										</button>
										{restoreFull ? (
											<div className={styles.formResult} role="alert">
												<p>{restoreFull}</p>
												<button
													type="button"
													className={styles.primary}
													disabled={pending}
													onClick={() => changeCancelled(false, true)}
												>
													Give a place anyway
												</button>
											</div>
										) : null}
										{shown.status === "waitlisted" &&
										!(shown.offer && !shown.offer.lapsed) ? (
											<button
												type="button"
												className={styles.secondary}
												disabled={pending}
												onClick={shown.approved ? offerAcceptedAgain : offer}
											>
												{shown.approved
													? "Hold their place again"
													: shown.offer
														? "Offer again"
														: "Offer a place"}
											</button>
										) : null}
										{shown.status === "waitlisted" ? (
											<button
												type="button"
												className={styles.danger}
												disabled={pending}
												onClick={() => {
													setTellGuest(true);
													setCancelNote("");
													setConfirmCancel(true);
												}}
											>
												{shown.approved
													? "Withdraw their acceptance"
													: "Take off the waiting list"}
											</button>
										) : null}
									</>
								) : (
									<>
										<IconButton
											label={mailing ? "Sending pass" : "Send pass"}
											tip={mailing ? "Sending…" : "Send pass"}
											tipAlign="start"
											disabled={pending || shown.status !== "confirmed"}
											onClick={emailPass}
											aria-busy={mailing}
										>
											<MailIcon />
										</IconButton>
										<IconButton
											label="Edit submission"
											onClick={() => {
												const guestId = shown.id;
												ref.current?.close();
												onEdit(guestId);
											}}
										>
											<EditIcon />
										</IconButton>
										<IconButton
											danger
											label="Delete submission"
											tipAlign="end"
											disabled={pending}
											onClick={() => {
												setTellGuest(true);
												setCancelNote("");
												setConfirmCancel(true);
											}}
										>
											<TrashIcon />
										</IconButton>
									</>
								)}
							</div>
						) : null}
					</div>
				)}
			</div>
			<Popup
				open={pass !== null}
				onClose={() => setPass(null)}
				title={shown ? `${shown.name}'s pass` : "Pass"}
			>
				{pass === "loading" || pass === null ? (
					<p className={styles.popupText} role="status">
						Making the pass…
					</p>
				) : pass.ok ? (
					<div className={styles.pass}>
						<div
							className={styles.passDesign}
							// biome-ignore lint/security/noDangerouslySetInnerHtml: drawn by renderPass on the server, every word escaped
							dangerouslySetInnerHTML={{ __html: pass.pass }}
						/>
						<div
							className={styles.passQr}
							role="img"
							aria-label={`QR code for ${pass.name}'s pass`}
							// biome-ignore lint/security/noDangerouslySetInnerHtml: an SVG the server drew from a token it signed; no guest text is in it
							dangerouslySetInnerHTML={{ __html: pass.svg }}
						/>
						<p className={styles.passCode}>{pass.ticketCode}</p>
						<p className={styles.popupText}>
							{pass.ticketName}, {pass.eventTitle}
							{pass.when ? `, ${pass.when}` : ""}
						</p>
					</div>
				) : (
					<p className={styles.popupText}>{pass.message}</p>
				)}
			</Popup>
			<Popup
				open={confirmCancel}
				onClose={() => setConfirmCancel(false)}
				title={
					shown
						? `Cancel ${shown.name}'s registration?`
						: "Cancel registration?"
				}
			>
				<p className={styles.popupText}>
					Their place goes back to the event and they leave the guest list.
					Their answers are kept, and you can restore them later from "Show
					cancelled guests".
				</p>
				<div className={styles.cancelFields}>
					<label className={styles.check}>
						<input
							type="checkbox"
							checked={tellGuest}
							onChange={(event) => setTellGuest(event.target.checked)}
						/>
						Email {shown?.name ?? "them"} that it’s cancelled
					</label>
					{tellGuest ? (
						<label className={styles.cancelLabel}>
							Message <span className={styles.formHint}>optional</span>
							<textarea
								className={styles.cancelNote}
								value={cancelNote}
								maxLength={500}
								rows={3}
								onChange={(event) => setCancelNote(event.target.value)}
								placeholder="Why, or what they can do now…"
							/>
						</label>
					) : null}
				</div>
				<div className={styles.footActions}>
					<button
						type="button"
						className={styles.secondary}
						onClick={() => setConfirmCancel(false)}
					>
						Keep them
					</button>
					<button
						type="button"
						className={styles.danger}
						disabled={pending}
						onClick={() => changeCancelled(true)}
					>
						{cancelling ? "Cancelling…" : "Cancel registration"}
					</button>
				</div>
			</Popup>
			<Popup
				open={confirmReject}
				onClose={() => setConfirmReject(false)}
				title={
					shown ? `Reject ${shown.name}'s application?` : "Reject application?"
				}
			>
				<p className={styles.popupText}>
					They won’t get a place. Their answers are kept, and you can still
					accept them later.
				</p>
				<div className={styles.cancelFields}>
					<label className={styles.cancelLabel}>
						Reason, shown to them{" "}
						<span className={styles.formHint}>optional</span>
						<textarea
							className={styles.cancelNote}
							value={rejectReason}
							maxLength={REVIEW_REASON_MAX}
							rows={3}
							onChange={(event) => setRejectReason(event.target.value)}
							placeholder="What was missing, or what they can do next…"
						/>
					</label>
					<label className={styles.check}>
						<input
							type="checkbox"
							checked={allowResubmit}
							onChange={(event) => setAllowResubmit(event.target.checked)}
						/>
						Let them change their answers and apply again
					</label>
				</div>
				<div className={styles.footActions}>
					<button
						type="button"
						className={styles.secondary}
						onClick={() => setConfirmReject(false)}
					>
						Keep it waiting
					</button>
					<button
						type="button"
						className={styles.danger}
						disabled={pending}
						onClick={() =>
							review({
								accept: false,
								reason: rejectReason,
								allowResubmit,
							})
						}
					>
						{cancelling ? "Rejecting…" : "Reject"}
					</button>
				</div>
			</Popup>
		</dialog>
	);
}

function PanelSkeleton() {
	return (
		<div className={styles.panelBody} aria-busy="true">
			<p className={styles.srOnly} role="status">
				Loading guest
			</p>
			<div className={styles.person} aria-hidden="true">
				<span className={`${styles.avatarLarge} ${styles.bone}`} />
				<div className={styles.personText}>
					<span className={`${styles.bone} ${styles.boneName}`} />
					<span className={`${styles.bone} ${styles.boneEmail}`} />
				</div>
			</div>
			<span
				className={`${styles.bone} ${styles.boneFacts}`}
				aria-hidden="true"
			/>
			<span
				className={`${styles.bone} ${styles.boneAction}`}
				aria-hidden="true"
			/>
		</div>
	);
}
