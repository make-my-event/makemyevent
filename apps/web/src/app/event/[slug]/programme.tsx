"use client";

import Link from "next/link";
import { useId, useState } from "react";
import styles from "./programme.module.css";
import type { SubEventRow, SubEventStatus } from "./sub-event-row";

/** Up to this many, every one shows, with no day buttons or search. */
const SHOW_ALL = 8;
/** Past that, each day opens with this many. */
const PER_DAY = 3;

/**
 * "Events in TRIBE 1.0": the main event's sub-events on its page, each an
 * event of its own, so each a small ticket: its poster, a tear line, then
 * when, what, where, the price and, only when there is something to say,
 * how it stands. By day, in time order. Calm by default: up to eight show
 * in full; more show three a day with "Show 4 more on Saturday", day
 * buttons once there is more than one day, and a search. Those already over
 * fold into "Ended" at the bottom. Each card opens that event's own page,
 * where guests register for it.
 */
export function Programme({
	title,
	timeZone,
	rows,
	className,
}: {
	/** The page's card frame. */
	className?: string | undefined;
	title: string;
	/** The main event's zone, for the day headings. */
	timeZone: string;
	rows: readonly SubEventRow[];
}) {
	const searchId = useId();
	const [day, setDay] = useState<string | null>(null);
	const [query, setQuery] = useState("");
	const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());

	const calm = rows.length > SHOW_ALL;
	const words = query.trim().toLowerCase();
	const matching = words
		? rows.filter((row) =>
				[row.title, ...row.details].join(" ").toLowerCase().includes(words),
			)
		: rows;
	const live = matching.filter((row) => row.status.kind !== "ended");
	const ended = matching.filter((row) => row.status.kind === "ended");
	const allDays = groupByDay(
		rows.filter((row) => row.status.kind !== "ended"),
		timeZone,
	);
	const days = groupByDay(live, timeZone);
	const shown = day ? days.filter((d) => d.key === day) : days;

	return (
		<section
			className={
				className ? `${className} ${styles.programme}` : styles.programme
			}
			id="events"
			aria-labelledby="events-label"
		>
			<div className={styles.head}>
				<h2 className={styles.label} id="events-label">
					Events in {title}
				</h2>
				<span className={styles.total}>
					{rows.length} {rows.length === 1 ? "event" : "events"}
				</span>
			</div>

			{calm ? (
				<div className={styles.tools}>
					<label className={styles.srOnly} htmlFor={searchId}>
						Search the events
					</label>
					<input
						id={searchId}
						className={styles.search}
						type="search"
						placeholder="Search events or rooms…"
						autoComplete="off"
						spellCheck={false}
						value={query}
						onChange={(e) => setQuery(e.target.value)}
					/>
					{allDays.length > 1 ? (
						// biome-ignore lint/a11y/useSemanticElements: a row of toggle buttons; a fieldset would draw a form
						<div
							className={styles.chips}
							role="group"
							aria-label="Show events on"
						>
							<button
								type="button"
								className={styles.chip}
								aria-pressed={day === null}
								onClick={() => setDay(null)}
							>
								All days
							</button>
							{allDays.map((d) => (
								<button
									key={d.key}
									type="button"
									className={styles.chip}
									aria-pressed={day === d.key}
									onClick={() => setDay(d.key)}
								>
									{d.short}
									<span className={styles.chipCount}>
										<span className={styles.srOnly}>, </span>
										{d.rows.length}
									</span>
								</button>
							))}
						</div>
					) : null}
				</div>
			) : null}

			{words && live.length === 0 && ended.length === 0 ? (
				<p className={styles.none} role="status">
					No events match “{query.trim()}”.
				</p>
			) : null}

			{shown.map((d) => {
				const all = !calm || day !== null || words || opened.has(d.key);
				const visible = all ? d.rows : d.rows.slice(0, PER_DAY);
				const hidden = d.rows.length - visible.length;
				return (
					<div key={d.key} className={styles.day}>
						<h3 className={styles.dayTitle}>
							{d.label}
							<span className={styles.dayCount}>
								<span className={styles.srOnly}>, </span>
								{d.rows.length}
								<span className={styles.srOnly}>
									{d.rows.length === 1 ? " event" : " events"}
								</span>
							</span>
						</h3>
						{visible.length > 0 ? (
							<ol className={styles.cards}>
								{visible.map((row) => (
									<Card key={row.id} row={row} />
								))}
							</ol>
						) : null}
						{hidden > 0 ? (
							<button
								type="button"
								className={styles.more}
								onClick={() => setOpened(new Set(opened).add(d.key))}
							>
								{visible.length === 0
									? `Show ${hidden} ${hidden === 1 ? "event" : "events"} on ${d.weekday}`
									: `Show ${hidden} more on ${d.weekday}`}
							</button>
						) : null}
					</div>
				);
			})}

			{ended.length > 0 && day === null ? (
				<details className={styles.ended} open={Boolean(words)}>
					<summary className={styles.endedSummary}>
						<span className={styles.chevron} aria-hidden="true" />
						Ended
						<span className={styles.dayCount}>
							<span className={styles.srOnly}>, </span>
							{ended.length}
						</span>
					</summary>
					<ol className={styles.cards}>
						{ended.map((row) => (
							<Card key={row.id} row={row} withDay timeZone={timeZone} />
						))}
					</ol>
				</details>
			) : null}
		</section>
	);
}

/**
 * "More in TRIBE 1.0 on Sunday", on a sub-event's page: a few of the other
 * events beside it, and the way to all of them on the main event's page.
 */
export function MoreIn({
	className,
	title,
	mainSlug,
	total,
	day,
	rows,
}: {
	className?: string | undefined;
	title: string;
	mainSlug: string;
	/** How many events the main event lists, this one included. */
	total: number;
	/** "Sunday" when these are on this one's day. */
	day: string | null;
	rows: readonly SubEventRow[];
}) {
	return (
		<section
			className={
				className ? `${className} ${styles.programme}` : styles.programme
			}
			aria-labelledby="more-in-label"
		>
			<div className={styles.head}>
				<h2 className={styles.label} id="more-in-label">
					More in {title}
					{day ? ` on ${day}` : ""}
				</h2>
				<Link
					className={styles.seeAll}
					href={`/event/${encodeURIComponent(mainSlug)}#events`}
				>
					See all {total} events
				</Link>
			</div>
			<ol className={styles.cards}>
				{rows.map((row) => (
					<Card key={row.id} row={row} withDay={day === null} />
				))}
			</ol>
		</section>
	);
}

/**
 * One sub-event as a small ticket: the poster (or its first letter on a
 * plain tile), the tear line, then when, the title, where, and on the right
 * the price and its status. The whole card is the link to its page.
 */
function Card({
	row,
	withDay = false,
	timeZone,
}: {
	row: SubEventRow;
	/** Where cards from different days meet (Ended, More in): the day too. */
	withDay?: boolean;
	timeZone?: string;
}) {
	const words = statusWords(row.status, row.timeZone);
	const act = actionOf(row, row.timeZone);
	return (
		<li className={styles.item}>
			{/* One link, the whole card; its "button" is part of it, not a second
			    control inside a link. Register lands on the form. */}
			<Link
				className={styles.card}
				href={`/event/${encodeURIComponent(row.slug)}${act.kind === "register" || act.kind === "waitlist" ? "#register" : ""}`}
				data-status={row.status.kind}
			>
				<span
					className={styles.poster}
					data-square={row.poster?.square ? "" : undefined}
				>
					{row.poster ? (
						// A small, fixed frame: the storage's own 540px copy, lazily.
						// biome-ignore lint/performance/noImgElement: storage images are served as stored, sized by the frame
						<img
							src={row.poster.src}
							alt=""
							width={540}
							height={row.poster.square ? 540 : 675}
							loading="lazy"
							decoding="async"
						/>
					) : (
						<span className={styles.initial} aria-hidden="true">
							{initialOf(row.title)}
						</span>
					)}
				</span>
				<span className={styles.tear} aria-hidden="true" />
				<span className={styles.what}>
					<span className={styles.when}>
						{row.startsAt ? (
							<time dateTime={row.startsAt}>
								{withDay
									? `${weekdayOf(row.startsAt, timeZone ?? row.timeZone)} `
									: ""}
								{timeOf(row.startsAt, row.timeZone)}
							</time>
						) : (
							"Time to be announced"
						)}
						{/* "1 left", "On now": in the time's own face, on every card
						    the same line. */}
						{words && act.kind === "register" ? (
							<span className={styles.state} data-status={row.status.kind}>
								· {words}
							</span>
						) : null}
					</span>
					{/* Every card has the same lines, each one line high, so no card
					    is taller than its neighbours and nothing shifts. */}
					<span className={styles.name} title={row.title}>
						{row.title}
					</span>
					<span className={styles.details}>
						{row.details.length > 0 ? row.details.join(" · ") : "\u00a0"}
					</span>
					<span className={styles.foot}>
						<span className={styles.price}>{row.price ?? ""}</span>
						{act.kind === "register" || act.kind === "waitlist" ? (
							<span className={styles.act} data-kind={act.kind}>
								{act.kind === "register" ? "Register" : "Join waitlist"}
							</span>
						) : (
							<span className={styles.stateWord} data-status={row.status.kind}>
								{act.words}
							</span>
						)}
					</span>
				</span>
			</Link>
		</li>
	);
}

function initialOf(title: string): string {
	const first = title.replace(/^\[[^\]]*\]\s*/, "").trim()[0] ?? "";
	return first.toLocaleUpperCase("en-IN");
}

/**
 * What a card's foot offers: Register or Join waitlist where a guest can,
 * otherwise the plain reason they can't (sold out, closed, ended…).
 */
function actionOf(
	row: SubEventRow,
	timeZone: string,
):
	| { kind: "register" }
	| { kind: "waitlist" }
	| { kind: "state"; words: string } {
	const status = row.status;
	if (status.kind === "full")
		return status.waitlist
			? { kind: "waitlist" }
			: { kind: "state", words: "Sold out" };
	if (status.kind === "none" || status.kind === "few" || status.kind === "now")
		return row.price === null
			? { kind: "state", words: "Registration closed" }
			: { kind: "register" };
	return { kind: "state", words: statusWords(status, timeZone) ?? "" };
}

function statusWords(status: SubEventStatus, timeZone: string): string | null {
	switch (status.kind) {
		case "now":
			return "On now";
		case "few":
			return `${status.left} left`;
		case "full":
			return status.waitlist ? "Full, waitlist open" : "Full";
		case "opens":
			return `Opens ${new Intl.DateTimeFormat("en-IN", {
				timeZone,
				day: "numeric",
				month: "short",
			}).format(new Date(status.at))}`;
		case "closed":
			return "Registration closed";
		case "ended":
			return "Ended";
		case "cancelled":
			return "Cancelled";
		default:
			return null;
	}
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

function weekdayOf(iso: string, timeZone: string): string {
	return new Intl.DateTimeFormat("en-IN", {
		timeZone,
		weekday: "short",
	}).format(new Date(iso));
}

/** By day in the main event's zone; those without a time last. */
function groupByDay(rows: readonly SubEventRow[], timeZone: string) {
	const keyOf = new Intl.DateTimeFormat("en-CA", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	});
	const label = new Intl.DateTimeFormat("en-IN", {
		timeZone,
		weekday: "long",
		day: "numeric",
		month: "long",
	});
	const short = new Intl.DateTimeFormat("en-IN", {
		timeZone,
		weekday: "short",
		day: "numeric",
	});
	const weekday = new Intl.DateTimeFormat("en-IN", {
		timeZone,
		weekday: "long",
	});
	const days: {
		key: string;
		label: string;
		short: string;
		weekday: string;
		rows: SubEventRow[];
	}[] = [];
	for (const row of rows) {
		const date = row.startsAt ? new Date(row.startsAt) : null;
		const key = date ? keyOf.format(date) : "tba";
		let d = days.find((x) => x.key === key);
		if (!d) {
			d = {
				key,
				label: date ? label.format(date) : "Time to be announced",
				short: date ? short.format(date) : "TBA",
				weekday: date ? weekday.format(date) : "the list",
				rows: [],
			};
			days.push(d);
		}
		d.rows.push(row);
	}
	return days;
}
