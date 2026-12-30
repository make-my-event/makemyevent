"use client";

import { durationLabel, zonedToUtc } from "@makemyevent/core";
import { useEffect, useId, useState } from "react";
import { browserZone } from "@/lib/browser-zone";
import styles from "./schedule-venue.module.css";
import { ZonePicker } from "./zone-picker";

export type ScheduleValues = {
	timeZone: string;
	startDate: string;
	startTime: string;
	endDate: string;
	endTime: string;
	/** "2026-11-22T09:00" on the event's clock, or "". */
	opensAt: string;
	closesAt: string;
};

type Field = "timeZone" | "start" | "end" | "opensAt" | "closesAt";

/** A new event's length until the host sets its end. */
const DEFAULT_LENGTH_MINUTES = 120;

/** "2026-12-12" and "09:30" as one field's "2026-12-12T09:30", or "". */
function joined(date: string, time: string): string {
	return date && time ? `${date}T${time}` : "";
}

/** A field's "2026-12-12T09:30" as its date and time. */
function split(local: string): [string, string] | [] {
	const [date, time] = local.split("T");
	return date && time ? [date, time.slice(0, 5)] : [];
}

/**
 * Minutes on a wall clock, counted as the clock reads: the zone's own
 * changes (summer time) are the zone's, and zonedToUtc applies them.
 */
function asMinutes(local: string): number {
	const [date = "", time = ""] = local.split("T");
	const [y, m, d] = date.split("-").map(Number);
	const [h, min] = time.split(":").map(Number);
	return Date.UTC(y ?? 0, (m ?? 1) - 1, d ?? 1, h ?? 0, min ?? 0) / 60_000;
}

function minutesBetween(from: string, to: string): number {
	return asMinutes(to) - asMinutes(from);
}

function addMinutes(local: string, minutes: number): string {
	return new Date((asMinutes(local) + minutes) * 60_000)
		.toISOString()
		.slice(0, 16);
}

/** "Sat, 12 Dec" in the host's language, for the summary line. */
function shortDate(date: string): string {
	const [y, m, d] = date.split("-").map(Number);
	if (!y || !m || !d) return "";
	return new Intl.DateTimeFormat(undefined, {
		weekday: "short",
		day: "numeric",
		month: "short",
		timeZone: "UTC",
	}).format(new Date(Date.UTC(y, m - 1, d)));
}

/**
 * Schedule & Registration: when the event runs, on the clock where it
 * happens, and when people can register. The summary under the dates says
 * how long it runs, so a slip like 9:30 pm for 9:30 am shows at once.
 *
 *   Time zone  [Asia/Kolkata (UTC+05:30)     ▾]
 *   Starts     [12/12/2026, 09:30]
 *   Ends       [12/12/2026, 17:30]
 *   ─ Runs 8h 00m, Sat 12 Dec ────────────────
 *   Registration opens   [ … ]   closes [ … ]
 */
export function ScheduleCard({
	value,
	onChange,
	error,
}: {
	value: ScheduleValues;
	onChange: (next: Partial<ScheduleValues>) => void;
	error: { field: Field; message: string } | null;
}) {
	const id = useId();
	const ids = {
		start: `${id}st`,
		end: `${id}en`,
		opens: `${id}op`,
		closes: `${id}cl`,
		summary: `${id}sum`,
	};
	const errorFor = (field: Field) =>
		error?.field === field ? error.message : null;

	// Dates in the host's own format, only in the browser (see the summary).
	const [mounted, setMounted] = useState(false);
	useEffect(() => setMounted(true), []);

	// A date put in first picks the host's own zone, so nothing is left
	// half set; they can change it after.
	const set = (next: Partial<ScheduleValues>) =>
		onChange(value.timeZone ? next : { timeZone: browserZone(), ...next });

	// One field sets both halves of the start. The end keeps up with it: an
	// end that was set moves with the start and keeps the event's length;
	// one that is empty, or would fall before the start, becomes two hours
	// after it, the length of a typical event, for the host to adjust.
	const setStart = (next: string) => {
		const [startDate = "", startTime = ""] = split(next);
		const change: Partial<ScheduleValues> = { startDate, startTime };
		const before = joined(value.startDate, value.startTime);
		const end = joined(value.endDate, value.endTime);
		if (next) {
			const kept = before && end > before ? end : null;
			const moved = kept ? addMinutes(next, minutesBetween(before, kept)) : "";
			const [endDate = "", endTime = ""] = split(
				moved > next ? moved : addMinutes(next, DEFAULT_LENGTH_MINUTES),
			);
			Object.assign(change, { endDate, endTime });
		}
		set(change);
	};

	/**
	 * An empty date-and-time field has no value until both its day and its
	 * time are set: picking only a day in the calendar changes nothing, so
	 * Save changes never appears. Pressed while empty, Starts begins at
	 * tomorrow 10:00 (and Ends two hours on, as setStart does), so the
	 * calendar opens on a whole moment and any day picked is a change.
	 * On pointer down, before the calendar opens with the old value.
	 */
	const fillEmptyStart = () => {
		if (value.startDate && value.startTime) return;
		const tomorrow = new Date();
		tomorrow.setDate(tomorrow.getDate() + 1);
		const day = [
			tomorrow.getFullYear(),
			String(tomorrow.getMonth() + 1).padStart(2, "0"),
			String(tomorrow.getDate()).padStart(2, "0"),
		].join("-");
		setStart(`${day}T10:00`);
	};

	const zone = value.timeZone;
	const startsAt =
		zone && value.startDate && value.startTime
			? zonedToUtc(value.startDate, value.startTime, zone)
			: null;
	const endsAt =
		zone && value.endDate && value.endTime
			? zonedToUtc(value.endDate, value.endTime, zone)
			: null;
	const length =
		startsAt && endsAt ? endsAt.getTime() - startsAt.getTime() : null;

	const summary =
		length === null
			? {
					tone: "muted",
					text: "Add a start and an end to see how long it runs.",
				}
			: length <= 0
				? { tone: "error", text: "Ends before it starts." }
				: {
						tone: "ok",
						// Dates in the host's own format, so only in the browser:
						// the server's language may differ, and the two must match.
						text: !mounted
							? `Runs ${durationLabel(length)}`
							: value.startDate === value.endDate
								? `Runs ${durationLabel(length)} on ${shortDate(value.startDate)}`
								: `Runs ${durationLabel(length)}, ${shortDate(value.startDate)} to ${shortDate(value.endDate)}`,
					};

	return (
		<section className={styles.panel} aria-labelledby={`${id}title`}>
			<header className={styles.panelHead}>
				<h3 className={styles.panelTitle} id={`${id}title`}>
					Schedule &amp; Registration
				</h3>
				<p className={styles.panelLead}>When it runs, on local time</p>
			</header>

			<div className={styles.card}>
				<ZonePicker
					value={value.timeZone}
					at={startsAt}
					error={errorFor("timeZone")}
					onChange={(timeZone) => onChange({ timeZone })}
				/>

				<div className={styles.moment}>
					<label className={styles.label} htmlFor={ids.start}>
						Starts
					</label>
					<input
						id={ids.start}
						type="datetime-local"
						className={styles.input}
						value={joined(value.startDate, value.startTime)}
						onPointerDown={fillEmptyStart}
						onChange={(event) => setStart(event.target.value)}
						aria-invalid={errorFor("start") ? true : undefined}
						aria-describedby={errorFor("start") ? `${ids.start}e` : ids.summary}
					/>
					<FieldError id={`${ids.start}e`} message={errorFor("start")} />
				</div>

				<div className={styles.moment}>
					<label className={styles.label} htmlFor={ids.end}>
						Ends
					</label>
					<input
						id={ids.end}
						type="datetime-local"
						className={styles.input}
						min={joined(value.startDate, value.startTime) || undefined}
						value={joined(value.endDate, value.endTime)}
						onPointerDown={() => {
							if (!value.endDate || !value.endTime) fillEmptyStart();
						}}
						onChange={(event) => {
							const [endDate = "", endTime = ""] = split(event.target.value);
							set({ endDate, endTime });
						}}
						aria-invalid={errorFor("end") ? true : undefined}
						aria-describedby={errorFor("end") ? `${ids.end}e` : ids.summary}
					/>
					<FieldError id={`${ids.end}e`} message={errorFor("end")} />
				</div>

				{/* The length of the event, live: the check a host does in their
				    head, done for them. */}
				<p
					className={styles.summary}
					data-tone={summary.tone}
					id={ids.summary}
					aria-live="polite"
				>
					<span className={styles.summaryTrack} aria-hidden="true" />
					<span className={styles.summaryText}>{summary.text}</span>
				</p>

				{/* One row: what it is on the left, the window on the right, as
				    from → to. Empty fields mean the defaults in the caption. */}
				<div className={styles.window}>
					<div className={styles.windowHead}>
						<p className={styles.windowTitle} id={`${id}reg`}>
							Registration
						</p>
						<p className={styles.windowLead} id={`${id}regh`}>
							Blank: open from publish to start
						</p>
					</div>
					<fieldset
						className={styles.windowFields}
						aria-labelledby={`${id}reg`}
						aria-describedby={`${id}regh`}
					>
						<input
							id={ids.opens}
							type="datetime-local"
							className={styles.input}
							aria-label="Registration opens"
							value={value.opensAt}
							max={value.closesAt || undefined}
							onChange={(event) => set({ opensAt: event.target.value })}
							aria-invalid={errorFor("opensAt") ? true : undefined}
							aria-errormessage={
								errorFor("opensAt") ? `${ids.opens}e` : undefined
							}
						/>
						<span className={styles.windowArrow} aria-hidden="true">
							→
						</span>
						<input
							id={ids.closes}
							type="datetime-local"
							className={styles.input}
							aria-label="Registration closes"
							value={value.closesAt}
							min={value.opensAt || undefined}
							max={
								value.endDate && value.endTime
									? `${value.endDate}T${value.endTime}`
									: undefined
							}
							onChange={(event) => set({ closesAt: event.target.value })}
							aria-invalid={errorFor("closesAt") ? true : undefined}
							aria-errormessage={
								errorFor("closesAt") ? `${ids.closes}e` : undefined
							}
						/>
					</fieldset>
					<FieldError id={`${ids.opens}e`} message={errorFor("opensAt")} />
					<FieldError id={`${ids.closes}e`} message={errorFor("closesAt")} />
				</div>
			</div>
		</section>
	);
}

export function FieldError({
	id,
	message,
}: {
	id: string;
	message: string | null;
}) {
	return message ? (
		<p className={styles.hint} id={id}>
			<span className={styles.error}>{message}</span>
		</p>
	) : null;
}
