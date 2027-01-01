import Link from "next/link";
import { ROLE_LABELS, managesEvent } from "@makemyevent/core";
import { CopyEventLink } from "./copy-event-link";
import { DeleteEventButton } from "./delete-event-button";
import { DuplicateEventButton } from "./duplicate-event-button";
import { RemoveEventButton } from "./remove-event-button";
import {
	CalendarIcon,
	EditIcon,
	PeopleIcon,
	RightIcon,
} from "@/components/icons";
import styles from "./events.module.css";
import { cardWhen } from "@/lib/event-text";
import { POSTER_SIZES, posterShape } from "@/lib/poster-shape";
import { initialsOf } from "./organized-events";
import type { OrganizedEvent } from "./types";

const registered = new Intl.NumberFormat("en-US");

/**
 * One event on the Organized list (Figma: TechNova events › Event card).
 *
 *   ┌──────┐ Title                          [⧉]
 *   │ art  │ #CODE  Venue
 *   │      │ 📅 Nov 24, 2026 · 11:00 AM GMT+5:30
 *   │      │ 👥 640 registered  (or ✎ Draft)
 *   │      │ - - - - - - - - - - - - - - - - - -
 *   └──────┘ [Manage ›]              ✎  🔗  🗑
 *
 * On phones the date comes first, beside the thumbnail with the title,
 * venue and count, as MakeMyPass orders it.
 *
 * Every line is one line: the title truncates rather than wraps, so every
 * card is the same height and the skeleton can be sized to it exactly.
 *
 * A press anywhere on the card is Manage: its link is stretched over the
 * card, so there is one link, not two, for the keyboard and screen readers.
 * The other controls sit above it.
 *
 * Manage and Edit are URLs, so they work without script and open in a new
 * tab. Copying the link, duplicating and deleting act here; Duplicate and
 * Delete ask first in a popup (one emails the team, the other can't be
 * undone). Only the owner duplicates: the copy is theirs.
 */
export function EventCard({ event }: { event: OrganizedEvent }) {
	const base = `/dashboard/${encodeURIComponent(event.slug)}`;
	const canEdit = managesEvent(event.role);

	return (
		<article className={styles.card}>
			<div className={styles.cover}>
				{event.coverUrl ? (
					// Organizer artwork at any size; the frame crops it. Decorative,
					// since the title beside it says the same thing.
					// biome-ignore lint/performance/noImgElement: user-uploaded artwork from storage, not a build-time asset
					<img
						className={styles.coverImage}
						src={event.coverUrl}
						alt=""
						width={POSTER_SIZES[posterShape(event.coverUrl)].small[0]}
						height={POSTER_SIZES[posterShape(event.coverUrl)].small[1]}
						loading="lazy"
						decoding="async"
					/>
				) : (
					<div className={styles.coverPlaceholder} aria-hidden="true">
						<span className={styles.coverInitials}>
							{initialsOf(event.title)}
						</span>
						{event.code ? (
							<span className={styles.coverCode}>{event.code}</span>
						) : null}
					</div>
				)}
			</div>

			<div className={styles.info}>
				<div className={styles.details}>
					<div className={styles.heading}>
						<div className={styles.titleRow}>
							<h2 className={styles.title} title={event.title}>
								{event.title}
							</h2>
							<MainEventBadge count={event.subEvents.length} />
						</div>
						{event.role === "owner" ? (
							<DuplicateEventButton eventId={event.id} title={event.title} />
						) : null}
					</div>

					<p className={styles.place}>
						{event.role !== "owner" ? (
							<span className={styles.code}>
								<span className={styles.srOnly}>Your role: </span>
								{ROLE_LABELS[event.role]}
							</span>
						) : null}
						{event.code ? (
							<span className={styles.code}>
								<span className={styles.srOnly}>Event code </span>#{event.code}
							</span>
						) : null}
						<span className={styles.venue}>
							{event.venue ?? "Venue not set"}
						</span>
					</p>

					<p className={`${styles.meta} ${styles.dateLine}`}>
						<CalendarIcon className={styles.metaIcon} />
						{event.startsAt ? (
							<time className={styles.when} dateTime={event.startsAt}>
								{cardWhen(event.startsAt, event.timeZone)}
							</time>
						) : (
							<span className={styles.when}>
								{cardWhen(event.startsAt, event.timeZone)}
							</span>
						)}
					</p>

					{event.published ? (
						<p className={`${styles.meta} ${styles.metaStrong}`}>
							<PeopleIcon className={styles.metaIcon} />
							<span className={styles.count}>
								{registered.format(event.registrations)} registered
								{event.status === "cancelled"
									? " · Cancelled"
									: event.status === "completed"
										? " · Completed"
										: null}
							</span>
						</p>
					) : (
						// Unpublished has no colour of its own: muted text, an
						// icon and the words.
						<p className={styles.meta}>
							<EditIcon className={styles.metaIconMuted} />
							<span className={styles.when}>Draft</span>
						</p>
					)}
				</div>

				<div className={styles.manageArea}>
					<div className={styles.tear} />
					<div className={styles.footer}>
						<Link
							className={styles.manage}
							href={`${base}/overview`}
							title={event.title}
						>
							Manage
							<span className={styles.srOnly}> {event.title}</span>
							<RightIcon className={styles.manageIcon} />
						</Link>

						<div className={styles.actions}>
							{canEdit ? (
								<Link
									className={styles.action}
									href={`${base}/edit`}
									title="Edit"
								>
									<span className={styles.srOnly}>Edit {event.title}</span>
									<EditIcon />
								</Link>
							) : null}
							<CopyEventLink url={event.publicUrl} title={event.title} />
							{/* Only the owner, as the database says too. A draft is deleted
							    outright; an event that is over is removed, keeping its
							    orders; one still ahead is cancelled first. */}
							{event.role !== "owner" ? null : !event.published ? (
								<DeleteEventButton
									eventId={event.id}
									title={event.title}
									guests={event.registrations}
								/>
							) : isOver(event) ? (
								<RemoveEventButton eventId={event.id} title={event.title} />
							) : null}
						</div>
					</div>
				</div>
			</div>
		</article>
	);
}

/** Completed, cancelled, or past its end: what the database lets be removed. */
function isOver(event: OrganizedEvent): boolean {
	if (event.status === "completed" || event.status === "cancelled") return true;
	const end = event.endsAt ?? event.startsAt;
	return (
		event.status === "published" && end !== null && Date.parse(end) < Date.now()
	);
}

/**
 * "Main event · 3 sub-events" beside a main event's title, so a fest stands
 * out from a single event at first glance. The title gives way first; on a
 * phone the pill shows only its icon and "3" (screen readers still hear
 * it all), and the bar under the card says Sub-events.
 */
function MainEventBadge({ count }: { count: number }) {
	if (count === 0) return null;
	return (
		<span className={styles.mainBadge}>
			<svg
				className={styles.mainBadgeIcon}
				viewBox="0 0 16 16"
				aria-hidden="true"
				focusable="false"
			>
				<rect x="1.75" y="4.75" width="9.5" height="9.5" rx="2" />
				<path d="M5 2.75h6.25a2 2 0 0 1 2 2V11" />
			</svg>
			<span className={styles.mainBadgeWords}>Main event · </span>
			{count}
			<span className={styles.mainBadgeWords}>
				{count === 1 ? " sub-event" : " sub-events"}
			</span>
		</span>
	);
}
