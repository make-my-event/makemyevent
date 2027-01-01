import { managesEvent } from "@makemyevent/core";
import Link from "next/link";
import { CalendarIcon, RightIcon } from "@/components/icons";
import { env } from "@/lib/env";
import { imageUrl } from "@/lib/storage";
import ui from "@/components/ui/ui.module.css";
import { initialsOf } from "../organized-events";
import { organizedHref, PHASE_LABELS } from "../types";
import { daysUntil, eventPhase } from "./event-phase";
import styles from "./event-header.module.css";
import { findManagedEvent, type ManagedEvent } from "./load-event";
import { publishNeeds } from "./publish-check";
import type { EventStatus } from "./publish-actions";
import { EditableTitle } from "./editable-title";
import { StatusControl } from "./status-control";

const relative = new Intl.RelativeTimeFormat("en-US", { numeric: "auto" });
const registeredCount = new Intl.NumberFormat("en-US");

/**
 * The event's name, date and state, above every section. It sits in the
 * layout, so it stays put while someone moves between sections.
 *
 *   ‹  ┌──┐  Unwind Circle: A Mini Workshop
 *      │UC│  📅 Sat, Nov 22, 2026 · 6:00 PM GMT+5:30   ● Upcoming · tomorrow
 *      └──┘
 *
 * The tile is the event's logo; without one its initials,
 * drawn like the cover on the Organized list. The last part counts down in
 * the event's own calendar days, so a host sees at once how close it is.
 *
 * Signed out, or not theirs: nothing here. The section's page answers those.
 */
export async function EventHeader({ slug }: { slug: string }) {
	const event = await findManagedEvent(slug);
	if (!event) return null;
	// Volunteers see the header, not the status control: the database would
	// refuse them.
	const status = event.status as EventStatus;
	const toTell = event._count.registrations;
	const publish = managesEvent(event.role) ? (
		<StatusControl
			eventId={event.id}
			slug={event.slug}
			status={status}
			needs={publishNeeds(event)}
			address={`${env.appUrl.replace(/^https?:\/\//, "")}/event/${event.slug}`}
			hasGuests={status !== "cancelled" && toTell > 0}
			endsAhead={event.endsAt !== null && event.endsAt.getTime() > Date.now()}
			guestsToTell={toTell}
			liveSubEvents={event._count.subEvents}
		/>
	) : null;
	return (
		<EventHeaderView
			event={event}
			now={new Date()}
			actions={publish}
			// Those who can change the event rename it here.
			renameId={managesEvent(event.role) ? event.id : null}
			// A sub-event names its main event; a link for whoever is on the
			// main event's team too.
			partOf={
				event.parent
					? {
							title: event.parent.title,
							href: event.parentRole
								? `/dashboard/${encodeURIComponent(event.parent.slug)}/sub-events`
								: null,
						}
					: null
			}
			subEvents={
				event.subEvents.length > 0
					? {
							count: event.subEvents.length,
							registered: event.subEvents.reduce(
								(sum, sub) =>
									sum +
									sub.ticketTypes.reduce(
										(n, t) => n + Number(t.registeredCount),
										0,
									),
								0,
							),
							href: `/dashboard/${encodeURIComponent(event.slug)}/sub-events`,
						}
					: null
			}
			// Back to the workspace the event is listed in: the host's, for
			// someone they invited.
			back={
				event.role === "owner"
					? "/dashboard"
					: organizedHref("", null, event.hostUserId)
			}
		/>
	);
}

/** The header itself, from the event; apart from the lookup so it can be seen alone. */
export function EventHeaderView({
	event,
	now,
	actions = null,
	back = "/dashboard",
	renameId = null,
	partOf = null,
	subEvents = null,
}: {
	event: Pick<
		ManagedEvent,
		"title" | "status" | "startsAt" | "endsAt" | "timeZone" | "logoPath"
	>;
	now: Date;
	/** At the end of the header: Publish, for those who manage the event. */
	actions?: React.ReactNode;
	/** The list the back arrow returns to. */
	back?: string;
	/** The event's id when the viewer may rename it; null shows the title only. */
	renameId?: string | null;
	/** The main event, when this is a sub-event; a link when the viewer runs it. */
	partOf?: { title: string; href: string | null } | null;
	/** Its sub-events, when it is a main event: how many, and their guests. */
	subEvents?: { count: number; registered: number; href: string } | null;
}) {
	const published = event.status !== "draft";
	const phase = eventPhase({ ...event, published }, now);
	const days = daysUntil(event.startsAt, event.timeZone, now);
	const countdown =
		days !== null && days !== 0 ? relative.format(days, "day") : null;

	return (
		<header className={styles.header}>
			<Link
				className={`${styles.back} ${ui.tipBelow} ${ui.tipStart}`}
				href={back}
			>
				<RightIcon className={styles.backIcon} />
				<span className={styles.srOnly}>All events</span>
				{/* The app's tooltip, as every icon button has, not the browser's. */}
				<span className={ui.tip} aria-hidden="true">
					All events
				</span>
			</Link>

			<div className={styles.tile} aria-hidden="true">
				{event.logoPath ? (
					// biome-ignore lint/performance/noImgElement: user-uploaded artwork from storage, not a build-time asset
					<img
						className={styles.tileImage}
						src={imageUrl(`${event.logoPath}-256.webp`)}
						alt=""
						decoding="async"
					/>
				) : (
					initialsOf(event.title) || "E"
				)}
			</div>

			<div className={styles.text}>
				{renameId ? (
					<EditableTitle eventId={renameId} title={event.title} />
				) : (
					<h1 className={styles.title} title={event.title}>
						{event.title}
					</h1>
				)}
				<p className={styles.meta}>
					<span className={styles.when}>
						<CalendarIcon className={styles.metaIcon} />
						{event.startsAt ? (
							<time dateTime={event.startsAt.toISOString()}>
								{formatDate(event.startsAt, event.timeZone)}
								<span className={styles.time}>
									{" · "}
									{formatTime(event.startsAt, event.timeZone)}
								</span>
							</time>
						) : (
							<span className={styles.unset}>Date not set</span>
						)}
					</span>
					{/* A draft says so on the status button beside: here only how
					    far off it is. Published, the phase (Today, Live,
					    Completed) is news the button doesn’t give. */}
					{phase === "draft" ? (
						countdown ? (
							<span className={styles.countdown}>{countdown}</span>
						) : null
					) : (
						<span className={styles.status} data-phase={phase}>
							<span className={styles.dot} aria-hidden="true" />
							{PHASE_LABELS[phase]}
							{countdown && phase !== "completed" && phase !== "cancelled" ? (
								<span className={styles.countdown}>
									{" · "}
									{countdown}
								</span>
							) : null}
						</span>
					)}
					{partOf ? (
						<span className={styles.partOf}>
							Part of{" "}
							{partOf.href ? (
								<Link className={styles.partOfLink} href={partOf.href}>
									{partOf.title}
								</Link>
							) : (
								<span className={styles.partOfName}>{partOf.title}</span>
							)}
						</span>
					) : null}
					{subEvents ? (
						<span className={styles.partOf}>
							<Link className={styles.partOfLink} href={subEvents.href}>
								{subEvents.count}{" "}
								{subEvents.count === 1 ? "sub-event" : "sub-events"}
							</Link>
							{" · "}
							{registeredCount.format(subEvents.registered)} registered across
							them
						</span>
					) : null}
				</p>
			</div>
			{actions ? <div className={styles.actions}>{actions}</div> : null}
		</header>
	);
}

/** "Sat, Nov 22, 2026", in the event's own zone. */
function formatDate(startsAt: Date, timeZone: string | null): string {
	return new Intl.DateTimeFormat("en-US", {
		timeZone: timeZone ?? "UTC",
		weekday: "short",
		month: "short",
		day: "numeric",
		year: "numeric",
	}).format(startsAt);
}

/** "6:00 PM", in the event's own zone. */
function formatTime(startsAt: Date, timeZone: string | null): string {
	return new Intl.DateTimeFormat("en-US", {
		timeZone: timeZone ?? "UTC",
		hour: "numeric",
		minute: "2-digit",
	}).format(startsAt);
}

/** The header's shape while the event loads: tile, a title line, a meta line. */
export function EventHeaderSkeleton() {
	return (
		<div className={styles.header} aria-hidden="true">
			<span className={styles.back} />
			<span className={`${styles.tile} ${styles.bone}`} />
			<div className={styles.text}>
				<span className={`${styles.bone} ${styles.boneTitle}`} />
				<span className={`${styles.bone} ${styles.boneMeta}`} />
			</div>
			<div className={styles.actions}>
				<span className={`${styles.bone} ${styles.boneAction}`} />
			</div>
		</div>
	);
}
