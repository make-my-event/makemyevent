import { managesEvent } from "@makemyevent/core";
import Link from "next/link";
import styles from "./events.module.css";
import { phaseOf } from "./organized-events";
import type { OrganizedEvent } from "./types";

/**
 * A main event's sub-events, folded under its card, closed at first:
 *
 *   ▸ 19 sub-events   3 drafts
 *     Sat 09:30   Opening ceremony          212
 *     Sat 14:00   Design thinking workshop  Draft
 *     Open Sub-events
 *
 * A native <details>, so it opens from the keyboard and without script.
 * Each row opens that sub-event's dashboard.
 */
export function SubEventsFold({
	event,
	now,
}: {
	event: OrganizedEvent;
	now: Date;
}) {
	const subs = event.subEvents;
	const drafts = subs.filter((sub) => phaseOf(sub, now) === "draft").length;
	return (
		<details className={styles.subs}>
			<summary className={styles.subsSummary}>
				<span className={styles.subsChevron} aria-hidden="true" />
				{subs.length} {subs.length === 1 ? "sub-event" : "sub-events"}
				{drafts > 0 ? (
					<span className={styles.subsDrafts}>
						{drafts} {drafts === 1 ? "draft" : "drafts"}
					</span>
				) : null}
			</summary>
			<ul className={styles.subsList}>
				{subs.map((sub) => {
					const phase = phaseOf(sub, now);
					return (
						<li key={sub.id}>
							<Link
								className={styles.subsRow}
								href={`/dashboard/${encodeURIComponent(sub.slug)}/overview`}
							>
								<span className={styles.subsWhen}>
									{sub.startsAt ? (
										<time dateTime={sub.startsAt}>
											{when(sub.startsAt, sub.timeZone)}
										</time>
									) : (
										"No date"
									)}
								</span>
								<span className={styles.subsName}>{sub.title}</span>
								<span className={styles.subsCount}>
									{phase === "draft" ? (
										"Draft"
									) : phase === "cancelled" ? (
										"Cancelled"
									) : (
										<>
											{sub.registrations}
											<span className={styles.srOnly}> registered</span>
										</>
									)}
								</span>
							</Link>
						</li>
					);
				})}
			</ul>
			{managesEvent(event.role) ? (
				<Link
					className={styles.subsOpen}
					href={`/dashboard/${encodeURIComponent(event.slug)}/sub-events`}
				>
					Open Sub-events
					<span className={styles.srOnly}> of {event.title}</span>
				</Link>
			) : null}
		</details>
	);
}

/** "Sat 09:30", in the sub-event's own zone. */
function when(iso: string, timeZone: string | null): string {
	const date = new Date(iso);
	const zone = timeZone ?? "UTC";
	const day = new Intl.DateTimeFormat("en-IN", {
		timeZone: zone,
		weekday: "short",
	}).format(date);
	const time = new Intl.DateTimeFormat("en-IN", {
		timeZone: zone,
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	}).format(date);
	return `${day} ${time}`;
}
