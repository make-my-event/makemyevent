"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { Tone } from "./glance-data";
import glanceStyles from "./glance.module.css";
import type { RecentRegistration } from "./recent-registrations";
import styles from "./recent-registrations.module.css";
import { exactTime, timeAgo } from "./time-ago";
import { initialOf } from "@/lib/initials";

const TONE_CLASS: Record<Tone, string | undefined> = {
	1: glanceStyles.tone1,
	2: glanceStyles.tone2,
	3: glanceStyles.tone3,
	4: glanceStyles.tone4,
	5: glanceStyles.tone5,
	rest: glanceStyles.toneRest,
};

/** How long a new registration stays tinted before it fades. */
const FRESH_MS = 4_000;

/**
 * The Recent registrations table. When the page refreshes with someone new
 * (watch-registrations.tsx), their row is tinted for a few seconds, a
 * screen reader hears who registered, and a short chime plays while the
 * page is in view. The first load is quiet: only arrivals after it count.
 */
export function RecentTable({
	rows,
	guestsHref,
	timeZone,
	now,
}: {
	rows: RecentRegistration[];
	guestsHref: string;
	timeZone: string | null;
	now: Date;
}) {
	const seen = useRef<Set<string> | null>(null);
	const [fresh, setFresh] = useState<string[]>([]);
	const [said, setSaid] = useState("");

	useEffect(() => {
		const before = seen.current;
		seen.current = new Set([...(before ?? []), ...rows.map((r) => r.id)]);
		if (!before) return;
		const arrived = rows.filter((r) => !before.has(r.id));
		if (arrived.length === 0) return;
		setFresh(arrived.map((r) => r.id));
		setSaid(
			arrived.length === 1
				? `${arrived[0]?.name} registered`
				: `${arrived.length} new registrations: ${arrived.map((r) => r.name).join(", ")}`,
		);
		if (document.visibilityState === "visible") chime();
		const timer = window.setTimeout(() => setFresh([]), FRESH_MS);
		return () => window.clearTimeout(timer);
	}, [rows]);

	return (
		<>
			<p className={styles.srOnly} aria-live="polite">
				{said}
			</p>
			<table className={styles.table}>
				<thead className={styles.head}>
					<tr>
						<th scope="col">Attendee</th>
						<th scope="col" className={styles.emailHead}>
							Email
						</th>
						<th scope="col" className={styles.ticketHead}>
							Ticket
						</th>
						<th scope="col" className={`${styles.end} ${styles.whenHead}`}>
							Registered
						</th>
					</tr>
				</thead>
				<tbody>
					{rows.map((row) => (
						<tr
							key={row.id}
							className={styles.row}
							data-new={fresh.includes(row.id) || undefined}
						>
							<td className={styles.attendeeCell}>
								{/* A flex box inside the cell: a cell itself must stay a cell. */}
								<div className={styles.attendee}>
									<span className={styles.avatar} aria-hidden="true">
										{initialOf(row.name)}
									</span>
									<span className={styles.who}>
										{/* Opens this guest’s panel in Guests, as the list does. */}
										<Link
											className={styles.name}
											title={row.name}
											href={`${guestsHref}?guest=${encodeURIComponent(row.id)}`}
										>
											{row.name}
										</Link>
										{/* Phones: the email column gives way, and the email moves here. */}
										<span className={styles.emailInline} title={row.email}>
											{row.email}
										</span>
									</span>
								</div>
							</td>
							<td className={styles.email} title={row.email}>
								{row.email}
							</td>
							<td className={styles.ticket}>
								<TicketChip row={row} />
							</td>
							<td className={`${styles.when} ${styles.end}`}>
								<time
									dateTime={row.at.toISOString()}
									title={exactTime(row.at, timeZone)}
								>
									{timeAgo(row.at, now, timeZone)}
								</time>
							</td>
						</tr>
					))}
				</tbody>
			</table>
		</>
	);
}

/** The ticket, as a chip with its Glance colour. */
function TicketChip({ row }: { row: RecentRegistration }) {
	return (
		<span className={styles.chip} title={row.ticketName}>
			<span
				className={`${glanceStyles.dot} ${TONE_CLASS[row.tone]}`}
				aria-hidden="true"
			/>
			<span className={styles.chipName}>{row.ticketName}</span>
		</span>
	);
}

let audio: AudioContext | null = null;

/**
 * A soft two-note chime, made in the browser. A browser keeps sound off
 * until the page has been clicked or typed in once; coming from another
 * dashboard page counts, and a page opened fresh wakes on its first press.
 */
function chime() {
	try {
		audio ??= new AudioContext();
	} catch {
		return; // No sound here; the tint and the announcement still say it.
	}
	const ctx = audio;
	if (ctx.state === "suspended") {
		void ctx.resume().catch(() => {});
		const wake = () => void ctx.resume().catch(() => {});
		window.addEventListener("pointerdown", wake, { once: true });
		window.addEventListener("keydown", wake, { once: true });
	}
	note(ctx, 784, 0, 0.12);
	note(ctx, 1175, 0.11, 0.22);
}

function note(ctx: AudioContext, freq: number, start: number, length: number) {
	const osc = ctx.createOscillator();
	const gain = ctx.createGain();
	osc.type = "sine";
	osc.frequency.value = freq;
	const t = ctx.currentTime + start;
	gain.gain.setValueAtTime(0, t);
	gain.gain.linearRampToValueAtTime(0.18, t + 0.015);
	gain.gain.exponentialRampToValueAtTime(0.001, t + length);
	osc.connect(gain).connect(ctx.destination);
	osc.start(t);
	osc.stop(t + length + 0.02);
}
