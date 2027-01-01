"use client";

import { EVENT_TITLE_MAX } from "@makemyevent/core";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { IconSwap } from "@/components/icon-swap";
import { LinkIcon, PlusIcon, SearchIcon, TickIcon } from "@/components/icons";
import { IconButton } from "@/components/ui/icon-button";
import { ProgressBar } from "@/components/ui/progress-bar";
import { useCopy } from "@/components/ui/use-copy";
import dialog from "../../create-event.module.css";
import { Popup } from "../../popup";
import type { EventPhase } from "../../types";
import { PHASE_LABELS } from "../../types";
import team from "../overview/team-card.module.css";
import {
	addSubEvent,
	type MoveInChoice,
	moveInChoices,
	moveSubEventIn,
	moveSubEventOut,
	setMainRegistration,
} from "./sub-event-actions";
import { SwitchRow } from "../edit/switch-row";
import styles from "./sub-events.module.css";

/** The most sub-events a main event has (app.sub_event_cap). */
const SUB_EVENTS_MAX = 30;

export type SubEventRow = {
	id: string;
	slug: string;
	title: string;
	phase: EventPhase;
	startsAt: string | null;
	timeZone: string;
	place: string | null;
	registered: number;
	capacity: number | null;
	url: string;
};

/**
 * Sub-events: the main event's own events, by day and time, the order guests
 * see them in on the event page.
 *
 *   Sub-events 19                       [Move an event in] [+ Add sub-event]
 *   842 registered across all   3 drafts to publish
 *   Saturday, 18 January
 *   09:30  Opening ceremony       ● Upcoming   212 / 300 ▬▬▬▭   🔗 ⇱
 *          Main auditorium
 *
 * Each row opens that sub-event's own dashboard.
 */
export function SubEventsCard({
	eventId,
	slug,
	title,
	timeZone,
	canMove,
	mainRegistration,
	rows,
}: {
	eventId: string;
	/** It takes registrations itself too, beside its sub-events. */
	mainRegistration: boolean;
	slug: string;
	title: string;
	/** The main event's zone, for the day headings. */
	timeZone: string;
	/** Owner or admin: moving in and out hands guests between teams. */
	canMove: boolean;
	rows: readonly SubEventRow[];
}) {
	const registered = rows.reduce((sum, row) => sum + row.registered, 0);
	const drafts = rows.filter((row) => row.phase === "draft").length;
	const full = rows.length >= SUB_EVENTS_MAX;
	const days = groupByDay(rows, timeZone);

	return (
		<section className={team.card} aria-labelledby="sub-events-title">
			<header className={team.header}>
				<div className={team.heading}>
					<h3 className={team.title} id="sub-events-title">
						Sub-events
					</h3>
					{rows.length > 0 ? (
						<span className={team.count}>
							<span className={team.srOnly}>, </span>
							{rows.length}
						</span>
					) : null}
				</div>
				<div className={team.tools}>
					{canMove && !full ? (
						<MoveInButton eventId={eventId} slug={slug} title={title} />
					) : null}
					{full ? null : <AddButton eventId={eventId} slug={slug} />}
				</div>
			</header>

			{rows.length === 0 ? (
				<p className={team.none}>
					Add one for each competition, workshop or talk. Each gets its own
					page, tickets and guests, listed on {title}’s page by day.
				</p>
			) : (
				<>
					<p className={styles.totals}>
						<span>
							<span className={styles.figure}>
								{registered.toLocaleString("en-IN")}
							</span>{" "}
							registered across all
						</span>
						{drafts > 0 ? (
							<span>
								<span className={styles.figure}>{drafts}</span>{" "}
								{drafts === 1 ? "draft" : "drafts"} to publish
							</span>
						) : null}
						{full ? (
							<span>{SUB_EVENTS_MAX} is the most one event can have.</span>
						) : null}
					</p>
					<MainRegistration
						eventId={eventId}
						slug={slug}
						title={title}
						on={mainRegistration}
					/>
					{days.map((day) => (
						<section
							key={day.key}
							className={styles.day}
							aria-labelledby={`day-${day.key}`}
						>
							<h4 className={styles.dayTitle} id={`day-${day.key}`}>
								{day.label}
								<span className={styles.dayCount}>
									<span className={team.srOnly}>, </span>
									{day.rows.length}
								</span>
							</h4>
							<ul className={styles.rows}>
								{day.rows.map((row) => (
									<Row
										key={row.id}
										row={row}
										eventId={eventId}
										slug={slug}
										title={title}
										canMove={canMove}
									/>
								))}
							</ul>
						</section>
					))}
				</>
			)}
		</section>
	);
}

/**
 * Whether guests can register on the main event itself, beside its
 * sub-events: a general entry pass, say. Off by default, when guests only
 * register in each sub-event.
 */
function MainRegistration({
	eventId,
	slug,
	title,
	on,
}: {
	eventId: string;
	slug: string;
	title: string;
	on: boolean;
}) {
	const router = useRouter();
	const [pending, startTransition] = useTransition();
	const [shown, setShown] = useState(on);
	const [error, setError] = useState<string | null>(null);
	useEffect(() => setShown(on), [on]);

	function change(value: boolean) {
		setShown(value);
		setError(null);
		startTransition(async () => {
			const result = await setMainRegistration(eventId, slug, value);
			if (!result.ok) {
				setShown(!value);
				setError(result.message);
				return;
			}
			router.refresh();
		});
	}

	return (
		<div className={styles.mainRegistration} aria-busy={pending || undefined}>
			<SwitchRow
				label={`Registration on ${title} too`}
				description={
					shown
						? "Its own tickets show beside the sub-events."
						: "Guests register in each sub-event."
				}
				checked={shown}
				disabled={pending}
				onChange={change}
			/>
			{error ? (
				<p className={team.formError} role="alert">
					{error}
				</p>
			) : null}
		</div>
	);
}

function Row({
	row,
	eventId,
	slug,
	title,
	canMove,
}: {
	row: SubEventRow;
	eventId: string;
	slug: string;
	title: string;
	canMove: boolean;
}) {
	const share =
		row.capacity && row.capacity > 0 ? row.registered / row.capacity : 0;
	return (
		<li className={styles.row}>
			<span className={styles.time}>
				{row.startsAt ? (
					<time dateTime={row.startsAt}>
						{timeOf(row.startsAt, row.timeZone)}
					</time>
				) : (
					<span className={styles.unset}>No time</span>
				)}
			</span>
			<span className={styles.what}>
				<Link
					className={styles.name}
					href={`/dashboard/${encodeURIComponent(row.slug)}/overview`}
				>
					{row.title}
				</Link>
				<span className={styles.place}>
					{row.place ?? <span className={styles.unset}>Room not set</span>}
				</span>
			</span>
			<span className={styles.status} data-phase={row.phase}>
				<span className={styles.dot} aria-hidden="true" />
				{PHASE_LABELS[row.phase]}
			</span>
			<span className={styles.count}>
				{row.phase === "draft" && row.registered === 0 ? (
					<span className={styles.unset}>
						<span aria-hidden="true">—</span>
						<span className={team.srOnly}>No guests yet</span>
					</span>
				) : (
					<>
						<span>
							{row.registered}
							{row.capacity ? ` / ${row.capacity}` : ""}
							<span className={team.srOnly}> registered</span>
						</span>
						{row.capacity ? (
							<ProgressBar share={share} className={styles.bar} />
						) : null}
					</>
				)}
			</span>
			<span className={team.actions}>
				{row.phase !== "draft" ? (
					<CopyLink url={row.url} title={row.title} />
				) : null}
				{canMove ? (
					<MoveOutButton
						eventId={eventId}
						slug={slug}
						title={title}
						row={row}
					/>
				) : null}
			</span>
		</li>
	);
}

function CopyLink({ url, title }: { url: string; title: string }) {
	const { copied, copy } = useCopy();
	return (
		<>
			<IconButton
				label={`Copy link to ${title}`}
				tip="Copy link"
				look="quiet"
				onClick={() => copy(url)}
			>
				<IconSwap swapped={copied} from={<LinkIcon />} to={<TickIcon />} />
			</IconButton>
			<span className={team.srOnly} aria-live="polite">
				{copied ? "Link copied" : ""}
			</span>
		</>
	);
}

/** Name it, then its Event Page opens for the rest. */
function AddButton({ eventId, slug }: { eventId: string; slug: string }) {
	const router = useRouter();
	const [open, setOpen] = useState(false);
	const [name, setName] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [pending, startTransition] = useTransition();
	const nameId = useId();
	const hintId = useId();
	const errorId = useId();
	const nameRef = useRef<HTMLInputElement>(null);

	// showModal() focuses Close first; the name is what the popup is for. The
	// popup's own effect (showModal) runs before this one.
	useEffect(() => {
		if (open) nameRef.current?.focus();
	}, [open]);

	return (
		<>
			<button
				type="button"
				className={team.add}
				aria-haspopup="dialog"
				onClick={() => {
					setName("");
					setError(null);
					setOpen(true);
				}}
			>
				<PlusIcon />
				Add sub-event
			</button>
			<Popup open={open} onClose={() => setOpen(false)} title="Add a sub-event">
				<form
					className={team.form}
					noValidate
					onSubmit={(e) => {
						e.preventDefault();
						if (name.trim() === "") {
							setError("Give the sub-event a name.");
							return;
						}
						setError(null);
						startTransition(async () => {
							const result = await addSubEvent(eventId, slug, name);
							if (!result.ok) setError(result.message);
							else if (result.href) router.push(result.href);
						});
					}}
				>
					<div className={dialog.field}>
						<label className={dialog.label} htmlFor={nameId}>
							Name
						</label>
						<input
							ref={nameRef}
							id={nameId}
							className={dialog.input}
							value={name}
							maxLength={EVENT_TITLE_MAX}
							placeholder="e.g. Agri-tech hackathon"
							autoComplete="off"
							aria-invalid={error ? true : undefined}
							aria-describedby={error ? `${hintId} ${errorId}` : hintId}
							onChange={(e) => {
								setName(e.target.value);
								setError(null);
							}}
						/>
						<p className={team.fieldHint} id={hintId}>
							It starts as a draft with this event’s place and form. Set its
							time, room and tickets next.
						</p>
					</div>
					{error ? (
						<p className={team.formError} id={errorId} role="alert">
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
							type="submit"
							className={dialog.primary}
							disabled={pending}
							aria-busy={pending || undefined}
						>
							{pending ? "Adding…" : "Add and continue"}
						</button>
					</div>
				</form>
			</Popup>
		</>
	);
}

/** Pick one of the same organization's events to list under this one. */
function MoveInButton({
	eventId,
	slug,
	title,
}: {
	eventId: string;
	slug: string;
	title: string;
}) {
	const [open, setOpen] = useState(false);
	const [choices, setChoices] = useState<MoveInChoice[] | null>(null);
	const [query, setQuery] = useState("");
	const [picked, setPicked] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [loading, startLoading] = useTransition();
	const [pending, startTransition] = useTransition();
	const searchId = useId();
	const groupId = useId();
	const searchRef = useRef<HTMLInputElement>(null);

	// As Add: past Close, to the search.
	useEffect(() => {
		if (open) searchRef.current?.focus();
	}, [open]);

	function show() {
		setChoices(null);
		setQuery("");
		setPicked(null);
		setError(null);
		setOpen(true);
		startLoading(async () => {
			const result = await moveInChoices(eventId);
			if (result.ok) setChoices(result.choices);
			else setError(result.message);
		});
	}

	const needle = query.trim().toLowerCase();
	const shown = (choices ?? []).filter((choice) =>
		choice.title.toLowerCase().includes(needle),
	);

	return (
		<>
			<button
				type="button"
				className={styles.secondary}
				aria-haspopup="dialog"
				onClick={show}
			>
				Move an event in
			</button>
			<Popup
				open={open}
				onClose={() => setOpen(false)}
				title={`Move an event into ${title}`}
				className={styles.moveDialog}
			>
				<form
					className={team.form}
					onSubmit={(e) => {
						e.preventDefault();
						if (!picked) {
							setError("Choose an event to move in.");
							return;
						}
						setError(null);
						startTransition(async () => {
							const result = await moveSubEventIn(eventId, slug, picked);
							if (result.ok) setOpen(false);
							else setError(result.message);
						});
					}}
				>
					<div className={styles.search}>
						<label className={team.srOnly} htmlFor={searchId}>
							Search your events
						</label>
						<input
							ref={searchRef}
							id={searchId}
							className={dialog.input}
							type="search"
							placeholder="Search your events"
							autoComplete="off"
							value={query}
							onChange={(e) => setQuery(e.target.value)}
						/>
						<SearchIcon className={styles.searchIcon} />
					</div>

					{choices === null ? (
						<p className={styles.pickNote} aria-busy={loading || undefined}>
							{loading ? "Finding your events…" : null}
						</p>
					) : choices.length === 0 ? (
						<p className={styles.pickNote}>
							No other events here to move in. Events from the same organization
							(or your personal ones, for a personal event) show here.
						</p>
					) : shown.length === 0 ? (
						<p className={styles.pickNote}>No event matches “{query}”.</p>
					) : (
						<fieldset className={styles.pick}>
							<legend className={team.srOnly}>Events</legend>
							{shown.map((choice) => (
								<label
									key={choice.id}
									className={styles.choice}
									data-blocked={choice.blocked ? "" : undefined}
								>
									<input
										type="radio"
										name={groupId}
										value={choice.id}
										checked={picked === choice.id}
										disabled={choice.blocked !== null}
										onChange={() => {
											setPicked(choice.id);
											setError(null);
										}}
									/>
									<span className={styles.choiceText}>
										<span className={styles.choiceName}>{choice.title}</span>
										<span className={styles.choiceMeta}>
											{choice.blocked ?? describe(choice)}
										</span>
									</span>
								</label>
							))}
						</fieldset>
					)}

					<p className={team.fieldHint}>
						Its page, tickets and guests stay as they are. Its page says “Part
						of {title}”, and this event’s team can manage it.
					</p>
					{error ? (
						<p className={team.formError} role="alert">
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
							type="submit"
							className={dialog.primary}
							disabled={pending || !picked}
							aria-busy={pending || undefined}
						>
							{pending ? "Moving…" : "Move in"}
						</button>
					</div>
				</form>
			</Popup>
		</>
	);
}

function MoveOutButton({
	eventId,
	slug,
	title,
	row,
}: {
	eventId: string;
	slug: string;
	title: string;
	row: SubEventRow;
}) {
	const [open, setOpen] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [pending, startTransition] = useTransition();

	return (
		<>
			<IconButton
				label={`Move ${row.title} out of ${title}`}
				tip="Move out"
				look="quiet"
				tipAlign="end"
				aria-haspopup="dialog"
				onClick={() => {
					setError(null);
					setOpen(true);
				}}
			>
				<MoveOutIcon />
			</IconButton>
			<Popup
				open={open}
				onClose={() => setOpen(false)}
				title={`Move ${row.title} out?`}
			>
				<div className={team.form}>
					<p className={styles.confirm}>
						It stays as an event on its own, with its page, tickets and guests.
						It’s no longer listed on {title}’s page, and {title}’s team can’t
						manage it any more.
					</p>
					{error ? (
						<p className={team.formError} role="alert">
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
							disabled={pending}
							aria-busy={pending || undefined}
							onClick={() =>
								startTransition(async () => {
									const result = await moveSubEventOut(eventId, slug, row.id);
									if (result.ok) setOpen(false);
									else setError(result.message);
								})
							}
						>
							{pending ? "Moving…" : "Move out"}
						</button>
					</div>
				</div>
			</Popup>
		</>
	);
}

/** An arrow leaving a bracket: out of the group. */
function MoveOutIcon() {
	return (
		<svg
			viewBox="0 0 24 24"
			width="16"
			height="16"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<path d="M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4" />
			<path d="M15 8l4 4-4 4M19 12H9" />
		</svg>
	);
}

/** "Sun, 19 Jan · Published · 64 registered". */
function describe(choice: MoveInChoice): string {
	const parts: string[] = [];
	if (choice.startsAt)
		parts.push(
			new Intl.DateTimeFormat("en-IN", {
				timeZone: choice.timeZone ?? "UTC",
				weekday: "short",
				day: "numeric",
				month: "short",
			}).format(new Date(choice.startsAt)),
		);
	parts.push(choice.status === "draft" ? "Draft" : "Published");
	if (choice.registered > 0) parts.push(`${choice.registered} registered`);
	return parts.join(" · ");
}

/** "09:30", in the sub-event's own zone. */
function timeOf(iso: string, timeZone: string): string {
	return new Intl.DateTimeFormat("en-IN", {
		timeZone,
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	}).format(new Date(iso));
}

/** Rows by their day in the main event's zone; those with no date last. */
function groupByDay(rows: readonly SubEventRow[], timeZone: string) {
	const keyOf = new Intl.DateTimeFormat("en-CA", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	});
	const labelOf = new Intl.DateTimeFormat("en-IN", {
		timeZone,
		weekday: "long",
		day: "numeric",
		month: "long",
	});
	const days: { key: string; label: string; rows: SubEventRow[] }[] = [];
	for (const row of rows) {
		const date = row.startsAt ? new Date(row.startsAt) : null;
		const key = date ? keyOf.format(date) : "undated";
		let day = days.find((d) => d.key === key);
		if (!day) {
			day = {
				key,
				label: date ? labelOf.format(date) : "No date yet",
				rows: [],
			};
			days.push(day);
		}
		day.rows.push(row);
	}
	return days;
}
