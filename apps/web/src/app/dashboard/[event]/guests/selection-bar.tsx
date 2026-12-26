"use client";

import {
	guestInitials,
	REVIEW_REASON_MAX,
	utcOffsetLabel,
	utcToZoned,
	zonedToUtc,
} from "@makemyevent/core";
import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import {
	BlockIcon,
	CloseIcon,
	DownloadIcon,
	MailIcon,
	PlusIcon,
	TickIcon,
} from "@/components/icons";
import { knownDoor } from "../scan-qr/door-memory";
import { checkInMany } from "./actions";
import {
	type Arrival,
	arrivalPlan,
	arrivalTime,
	passesText,
	placesText,
	reviewText,
} from "./bulk-text";
import { cancelPlaces, givePlaces } from "./guest-writes";
import type { GuestRow } from "./guests-data";
import { sendPasses } from "./passes";
import { reviewGuests } from "./review-actions";
import styles from "./selection-bar.module.css";

/** Passes go ten at a time (sendPasses' own batch). */
const PASS_BATCH = 10;

type Message = { tone: "ok" | "error"; text: string };

/**
 * The bar that rises under the list once guests are picked: a ticket stub.
 * The stub holds the count and the passes picked last; past its
 * perforation are the actions this person may take on all of them at once.
 * Volunteers get Check in only. Paid places are never cancelled here: that
 * goes through a refund on Finance.
 */
export function SelectionBar({
	eventId,
	picked,
	canManage,
	cancelledView,
	timeZone,
	eventDates,
	onClear,
	onDone,
}: {
	eventId: string;
	/** The picked rows, in the order they were picked. */
	picked: GuestRow[];
	canManage: boolean;
	/** The list shows cancelled guests: Give places back, nothing else. */
	cancelledView: boolean;
	/** The event's clock; arrival times are read on it. */
	timeZone: string | null;
	/**
	 * The event's first and last days on its clock, and when it starts:
	 * after them, Check in asks which day they came (a late check-in).
	 */
	eventDates: { first: string; last: string; startTime: string } | null;
	onClear: () => void;
	/** Finished: what to tell them, and whether the list changed. */
	onDone: (message: Message, changed: boolean) => void;
}) {
	const id = useId();
	const pathname = usePathname();
	const [busy, start] = useTransition();
	const [doing, setDoing] = useState<string | null>(null);
	// The small card open above the bar: Check in's arrival time, or the
	// Cancel places confirm.
	const [open, setOpen] = useState<"arrival" | "cancel" | "reject" | null>(
		null,
	);
	// Rejecting picked applications: one reason and choice for them all.
	const [rejectReason, setRejectReason] = useState("");
	const [allowResubmit, setAllowResubmit] = useState(false);
	const zone = timeZone ?? "UTC";
	const today = utcToZoned(new Date(), zone).date;
	const plan = arrivalPlan(today, eventDates);
	const [arrival, setArrival] = useState<Arrival>(
		plan.when === "after" ? "pick" : "now",
	);
	// One date-and-time field, on the event's clock ("2026-12-01T21:30"):
	// after the event it starts on its first day, at the time it started;
	// during it, at now.
	const clock = utcToZoned(new Date(), zone);
	const [pickedAt, setPickedAt] = useState(
		plan.when === "after"
			? `${plan.days[0] ?? today}T${eventDates?.startTime ?? "09:00"}`
			: `${clock.date}T${clock.time}`,
	);
	const [pickedDay = "", pickedTime = ""] = pickedAt.split("T");
	// The field can't go before the event's first day or past now.
	const lastDay = plan.days.at(-1) ?? today;
	const minAt = `${plan.days[0] ?? today}T00:00`;
	const maxAt =
		lastDay === today ? `${clock.date}T${clock.time}` : `${lastDay}T23:59`;
	const toInstant = (day: string, time: string) => zonedToUtc(day, time, zone);
	const arrivalNow = () =>
		arrivalTime(
			arrival,
			{ day: pickedDay, time: pickedTime },
			new Date(),
			today,
			toInstant,
			plan.days,
		);
	const [email, setEmail] = useState(true);
	const [stamped, setStamped] = useState<number | null>(null);
	const cardRef = useRef<HTMLDivElement>(null);
	const n = picked.length;
	const ids = picked.map((g) => g.id);
	const paid = picked.filter(
		(g) => g.source === "paid" && g.status !== "cancelled",
	).length;
	const waiting = picked.some((g) => g.status === "waitlisted");
	// Applications (Needs approval): pending ones can be accepted or
	// rejected; rejected ones accepted after all.
	const applying = picked.filter((g) => g.status === "pending").length;
	const acceptable = picked.filter(
		(g) => g.status === "pending" || g.status === "rejected",
	).length;
	// Only applications picked: no pass to send, nobody to check in.
	const onlyApplications = acceptable === n;
	const cancellable = n - paid;

	const when = arrivalNow();
	// Organizers say when they arrived, once the event's days have begun;
	// volunteers, and anyone before the event, check in as now.
	const asks = canManage && plan.when !== "before";

	// Esc closes a card, then clears the selection.
	useEffect(() => {
		function onKey(event: KeyboardEvent) {
			if (event.key !== "Escape" || event.defaultPrevented) return;
			if (open) setOpen(null);
			else if (!busy) onClear();
		}
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [open, busy, onClear]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: on opening only
	useEffect(() => {
		if (open)
			cardRef.current
				?.querySelector<HTMLElement>("input:checked, button")
				?.focus();
	}, [open]);

	function run(label: string, work: () => Promise<void>) {
		setDoing(label);
		start(async () => {
			try {
				await work();
			} finally {
				setDoing(null);
			}
		});
	}

	function checkIn() {
		// Read again at the press: "15 min ago" is from now, not from opening.
		const at =
			asks && open === "arrival" ? arrivalNow() : { at: null, error: false };
		if (at.error) return;
		setOpen(null);
		run("checkin", async () => {
			const result = await checkInMany(
				eventId,
				ids,
				knownDoor(eventId),
				at.at?.toISOString() ?? null,
			);
			if (!result.ok)
				return onDone({ tone: "error", text: result.message }, false);
			// The stamp lands on the stub, then the bar steps away.
			setStamped(n);
			await new Promise((r) => setTimeout(r, 900));
			setStamped(null);
			onDone(
				{
					tone: "ok",
					text: `Checked in ${n} ${n === 1 ? "guest" : "guests"}.`,
				},
				true,
			);
		});
	}

	function resend() {
		run("resend", async () => {
			const total = { sent: 0, skipped: [], failed: [] } as {
				sent: number;
				skipped: { name: string; reason: string }[];
				failed: { name: string; reason: string }[];
			};
			for (let i = 0; i < ids.length; i += PASS_BATCH) {
				const result = await sendPasses(eventId, ids.slice(i, i + PASS_BATCH));
				if (!result.ok) {
					if (total.sent === 0)
						return onDone({ tone: "error", text: result.message }, false);
					total.failed.push({ name: "the rest", reason: result.message });
					break;
				}
				total.sent += result.sent;
				total.skipped.push(...result.skipped);
				total.failed.push(...result.failed);
			}
			onDone(passesText(total), total.sent > 0);
		});
	}

	function give() {
		run("give", async () => {
			const result = await givePlaces(eventId, ids);
			if (!result.ok)
				return onDone({ tone: "error", text: result.message }, false);
			onDone(placesText("give", result), result.done > 0);
		});
	}

	function accept() {
		run("accept", async () => {
			const result = await reviewGuests(eventId, ids, { accept: true });
			if (!result.ok)
				return onDone({ tone: "error", text: result.message }, false);
			onDone(reviewText(true, result), result.done > 0);
		});
	}

	function reject() {
		setOpen(null);
		run("reject", async () => {
			const result = await reviewGuests(eventId, ids, {
				accept: false,
				reason: rejectReason,
				allowResubmit,
			});
			if (!result.ok)
				return onDone({ tone: "error", text: result.message }, false);
			setRejectReason("");
			setAllowResubmit(false);
			onDone(reviewText(false, result), result.done > 0);
		});
	}

	function cancel() {
		setOpen(null);
		run("cancel", async () => {
			const result = await cancelPlaces(eventId, ids, { email, message: "" });
			if (!result.ok)
				return onDone({ tone: "error", text: result.message }, false);
			onDone(placesText("cancel", result), result.done > 0);
		});
	}

	return (
		<div className={styles.dock}>
			{open === "arrival" ? (
				<div
					ref={cardRef}
					className={styles.confirm}
					role="dialog"
					aria-labelledby={`${id}arrival`}
				>
					<p className={styles.confirmTitle} id={`${id}arrival`}>
						When did they arrive?
					</p>
					{plan.when === "after" ? (
						<p className={styles.confirmBody}>
							The event has ended, so this is a late check-in. Their check-in
							shows when it was added.
						</p>
					) : (
						<fieldset
							className={styles.choices}
							aria-labelledby={`${id}arrival`}
						>
							{(
								[
									["now", "Now"],
									["15", "15 min ago"],
									["60", "1 hour ago"],
									["pick", "Pick a time"],
								] as const
							).map(([value, label]) => (
								<label key={value} className={styles.choice}>
									<input
										type="radio"
										name={`${id}arrival`}
										className={styles.srOnly}
										checked={arrival === value}
										onChange={() => setArrival(value)}
									/>
									{label}
								</label>
							))}
						</fieldset>
					)}
					{arrival === "pick" ? (
						<label className={styles.timeField}>
							<span className={styles.timeLabel}>
								Date and time
								{timeZone ? ` (${utcOffsetLabel(timeZone, new Date())})` : ""}
							</span>
							<input
								type="datetime-local"
								className={styles.timeInput}
								value={pickedAt}
								min={minAt}
								max={maxAt}
								aria-invalid={when.error && pickedAt !== "" ? true : undefined}
								aria-describedby={`${id}hint`}
								onChange={(event) => setPickedAt(event.target.value)}
							/>
						</label>
					) : null}
					<p
						className={styles.confirmBody}
						id={`${id}hint`}
						data-error={when.error && pickedAt !== "" ? true : undefined}
					>
						{when.hint}
					</p>
					<button
						type="button"
						className={styles.go}
						onClick={checkIn}
						disabled={when.error}
					>
						Check in {n}
					</button>
				</div>
			) : null}
			{open === "reject" ? (
				<div
					ref={cardRef}
					className={styles.confirm}
					role="dialog"
					aria-labelledby={`${id}reject`}
				>
					<p className={styles.confirmTitle} id={`${id}reject`}>
						Reject {applying} {applying === 1 ? "application" : "applications"}?
					</p>
					<p className={styles.confirmBody}>
						They won't get a place. You can still accept them later.
					</p>
					<label className={styles.reasonField}>
						<span className={styles.timeLabel}>
							Reason, shown to them (optional)
						</span>
						<textarea
							className={styles.reasonInput}
							value={rejectReason}
							maxLength={REVIEW_REASON_MAX}
							rows={3}
							onChange={(event) => setRejectReason(event.target.value)}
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
					<div className={styles.confirmActions}>
						<button
							type="button"
							className={styles.keep}
							onClick={() => setOpen(null)}
						>
							Keep waiting
						</button>
						<button type="button" className={styles.danger} onClick={reject}>
							Reject
						</button>
					</div>
				</div>
			) : null}
			{open === "cancel" ? (
				<div
					ref={cardRef}
					className={styles.confirm}
					role="dialog"
					aria-labelledby={`${id}confirm`}
				>
					<p className={styles.confirmTitle} id={`${id}confirm`}>
						{cancellable === 0
							? "Every guest picked has paid"
							: `Cancel ${cancellable} ${cancellable === 1 ? "place" : "places"}?`}
					</p>
					<p className={styles.confirmBody}>
						{cancellable === 0
							? "Cancelling keeps their money. Refund them on Finance instead, which cancels their place with it."
							: paid > 0
								? `${paid} paid ${paid === 1 ? "guest stays" : "guests stay"}: refund them on Finance. Cancelled guests leave the list and can be given their place back.`
								: "They leave the list and the counts, and can be given their place back."}
					</p>
					{cancellable > 0 ? (
						<label className={styles.check}>
							<input
								type="checkbox"
								checked={email}
								onChange={(event) => setEmail(event.target.checked)}
							/>
							Email them that their place is cancelled
						</label>
					) : null}
					<div className={styles.confirmActions}>
						<button
							type="button"
							className={styles.keep}
							onClick={() => setOpen(null)}
						>
							{cancellable === 0 ? "Close" : "Keep places"}
						</button>
						{cancellable > 0 ? (
							<button type="button" className={styles.danger} onClick={cancel}>
								Cancel {cancellable === 1 ? "place" : "places"}
							</button>
						) : null}
					</div>
				</div>
			) : null}

			<section className={styles.stub} aria-label="Selected guests">
				<div className={styles.tear}>
					<span className={styles.stack} aria-hidden="true">
						{picked.slice(-3).map((guest, i, shown) => (
							<span
								key={guest.id}
								className={styles.pass}
								data-depth={shown.length - 1 - i}
							>
								{guestInitials(guest.name)}
							</span>
						))}
					</span>
					<p className={styles.count}>
						{stamped !== null ? (
							<span className={styles.stamp}>{stamped} checked in</span>
						) : (
							<>
								<span key={n} className={styles.number}>
									{n}
								</span>{" "}
								selected
							</>
						)}
					</p>
				</div>
				<span className={styles.perforation} aria-hidden="true" />
				<div className={styles.actions}>
					{canManage && !cancelledView && !onlyApplications ? (
						<button
							type="button"
							className={styles.action}
							disabled={busy}
							aria-busy={doing === "resend" || undefined}
							onClick={resend}
						>
							<MailIcon />
							{doing === "resend" ? "Sending…" : "Resend passes"}
						</button>
					) : null}
					{!cancelledView && !onlyApplications ? (
						<button
							type="button"
							className={`${styles.action} ${styles.goAction}`}
							disabled={busy}
							aria-busy={doing === "checkin" || undefined}
							aria-expanded={asks ? open === "arrival" : undefined}
							onClick={() =>
								asks
									? setOpen(open === "arrival" ? null : "arrival")
									: checkIn()
							}
						>
							<TickIcon />
							{doing === "checkin" ? "Checking in…" : "Check in"}
						</button>
					) : null}
					{canManage && acceptable > 0 && !cancelledView ? (
						<button
							type="button"
							className={`${styles.action} ${styles.goAction}`}
							disabled={busy}
							aria-busy={doing === "accept" || undefined}
							onClick={accept}
						>
							<TickIcon />
							{doing === "accept" ? "Accepting…" : `Accept ${acceptable}`}
						</button>
					) : null}
					{canManage && applying > 0 && !cancelledView ? (
						<button
							type="button"
							className={styles.action}
							disabled={busy}
							aria-expanded={open === "reject"}
							aria-busy={doing === "reject" || undefined}
							onClick={() => setOpen(open === "reject" ? null : "reject")}
						>
							<CloseIcon />
							{doing === "reject" ? "Rejecting…" : `Reject ${applying}`}
						</button>
					) : null}
					{canManage && (waiting || cancelledView) ? (
						<button
							type="button"
							className={styles.action}
							disabled={busy}
							aria-busy={doing === "give" || undefined}
							onClick={give}
						>
							<PlusIcon />
							{doing === "give" ? "Giving…" : "Give places"}
						</button>
					) : null}
					{canManage ? (
						<a
							className={styles.action}
							href={`${pathname}/export?ids=${ids.join(",")}`}
							download
						>
							<DownloadIcon />
							Export
						</a>
					) : null}
					{canManage && !cancelledView ? (
						<button
							type="button"
							className={`${styles.action} ${styles.stop}`}
							disabled={busy}
							aria-expanded={open === "cancel"}
							aria-busy={doing === "cancel" || undefined}
							onClick={() => setOpen(open === "cancel" ? null : "cancel")}
						>
							<BlockIcon />
							{doing === "cancel" ? "Cancelling…" : "Cancel places"}
						</button>
					) : null}
					<button
						type="button"
						className={`${styles.action} ${styles.clear}`}
						disabled={busy}
						onClick={onClear}
					>
						<CloseIcon />
						<span className={styles.srOnly}>Clear selection</span>
					</button>
				</div>
			</section>
		</div>
	);
}
