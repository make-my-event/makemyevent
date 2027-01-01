import type { DirectoryFilters } from "@makemyevent/core";
import Link from "next/link";
import { cardWhen } from "@/app/event/[slug]/when";
import { CalendarIcon, GlobeIcon, PinIcon } from "@/components/icons";
import type { DirectoryEvent, DirectoryTicket } from "@/lib/event-directory";
import { posterShape } from "@/lib/poster-shape";
import { imageUrl } from "@/lib/storage";
import { availability, priceText } from "./card-state";
import styles from "./directory.module.css";

/**
 * One event in the directory. The whole card opens the event's page: the
 * title is the link, and its hit area is stretched over the card, so a
 * screen reader hears one link with the event's name rather than a poster,
 * a title and a price as three.
 *
 *   grid      [price]  [status]   compact   [    ] title           ┊  price
 *             poster (4:5)                  [thumb] by host         ┊  chip
 *             title                         [    ] ▦ Today, 3:30 pm ┊
 *             by host                              ⌖ venue, city    ┊
 *             ▦ Today, 3:30 pm
 *             ⌖ place
 *
 * The name comes first, then who runs it; the date and place each carry an
 * icon so a first-time visitor can tell which line is which.
 */

/** The compact row's venue line: "Pepper House, Kochi", "Online", or both. */
export function venueText(event: DirectoryEvent): string {
	const parts = [event.venueName, event.venueCity].filter(
		(part, i, all): part is string => Boolean(part) && all.indexOf(part) === i,
	);
	const venue = parts.join(", ");
	if (event.format === "online") return "Online";
	if (event.format === "hybrid")
		return venue ? `${venue}, and online` : "In person and online";
	return venue || "Venue to be announced";
}

/** "Kochi", "Online", "Kochi and online"; the venue's name before a city was kept. */
export function placeText(event: DirectoryEvent): string {
	const place = event.venueCity ?? event.venueName;
	if (event.format === "online") return "Online";
	if (event.format === "hybrid")
		return place ? `${place} and online` : "In person and online";
	return place ?? "Venue to be announced";
}

export function EventCard({
	event,
	tickets,
	view,
	now,
	eager,
	heading = 2,
}: {
	event: DirectoryEvent;
	tickets: DirectoryTicket[];
	view: DirectoryFilters["view"];
	now: Date;
	eager: boolean;
	/** h2 in a plain list; h3 under a heading of its own (a day group, a section). */
	heading?: 2 | 3;
}) {
	const Title = heading === 3 ? "h3" : "h2";
	const when = cardWhen(event.startsAt, event.endsAt, event.timeZone, now);
	const status = availability(
		{
			status: "published",
			startsAt: event.startsAt,
			endsAt: event.endsAt,
			publishedAt: event.publishedAt,
			registrationOpensAt: event.registrationOpensAt,
			registrationClosesAt: event.registrationClosesAt,
			registrationPaused: event.registrationPaused,
			capacity: event.capacity,
		},
		tickets,
		now,
		event.timeZone,
	);
	const price = priceText(tickets, event.currency);
	const place = placeText(event);

	return (
		<article className={styles.card} data-view={view}>
			<div className={styles.media}>
				{event.posterPath ? (
					<PosterImage
						path={event.posterPath}
						alt={event.posterAlt ?? ""}
						view={view}
						eager={eager}
					/>
				) : (
					<DefaultPoster />
				)}
				{view === "grid" ? (
					// Price and whether there's a place, in small boxes on the
					// poster's top edge.
					<div className={styles.badges}>
						{price ? <span className={styles.priceBadge}>{price}</span> : null}
						<span className={styles.chip} data-tone={status.tone}>
							{status.label}
						</span>
					</div>
				) : null}
			</div>
			<div className={styles.body}>
				<Title className={styles.cardTitle}>
					<Link className={styles.cardLink} href={`/event/${event.slug}`}>
						{event.title}
					</Link>
				</Title>
				{event.host || event.subEvents > 0 ? (
					<p className={styles.host}>
						{event.host ? `by ${event.host}` : null}
						{event.host && event.subEvents > 0 ? " · " : null}
						{/* A fest: its events are on its page. */}
						{event.subEvents > 0
							? `${event.subEvents} ${event.subEvents === 1 ? "event" : "events"}`
							: null}
					</p>
				) : null}
				<p className={styles.fact}>
					<CalendarIcon />
					<time dateTime={event.startsAt}>{when}</time>
				</p>
				<p className={styles.fact}>
					{event.format === "online" ? <GlobeIcon /> : <PinIcon />}
					<span>{view === "compact" ? venueText(event) : place}</span>
				</p>
			</div>
			{view === "compact" ? (
				<div className={styles.foot}>
					<span className={styles.price}>{price}</span>
					<span className={styles.chip} data-tone={status.tone}>
						{status.label}
					</span>
				</div>
			) : null}
		</article>
	);
}

/**
 * The organizer's poster in a 4:5 frame. A portrait one fills it; a square
 * one sits in the middle, whole, over a softened, darkened copy of itself,
 * the same file, so it costs no second download.
 */
function PosterImage({
	path,
	alt,
	view,
	eager,
}: {
	path: string;
	alt: string;
	view: DirectoryFilters["view"];
	eager: boolean;
}) {
	const shape = posterShape(path);
	const small = imageUrl(`${path}-540.webp`);
	const large = imageUrl(`${path}-1080.webp`);
	const height = shape === "square" ? 1080 : 1350;
	const sizes =
		view === "compact"
			? "72px"
			: "(min-width: 1024px) 250px, (min-width: 640px) 30vw, 48vw";
	return (
		<div className={styles.poster} data-shape={shape}>
			{shape === "square" ? (
				// biome-ignore lint/performance/noImgElement: the organizer's upload, pre-sized in storage
				<img
					className={styles.posterFill}
					src={small}
					width={540}
					height={540}
					alt=""
					aria-hidden="true"
					loading={eager ? "eager" : "lazy"}
					decoding="async"
				/>
			) : null}
			{/* biome-ignore lint/performance/noImgElement: the organizer’s upload, pre-sized in storage */}
			<img
				className={styles.posterImage}
				src={small}
				srcSet={`${small} 540w, ${large} 1080w`}
				sizes={sizes}
				width={1080}
				height={height}
				alt={alt}
				loading={eager ? "eager" : "lazy"}
				fetchPriority={eager ? "high" : "auto"}
				decoding="async"
			/>
		</div>
	);
}

/**
 * For an event without a poster: a plain panel with the MakeMyEvent mark in
 * a thin frame. It carries no words, so nothing on the card is said twice;
 * the mark is the logo artwork, in its own colours (CLAUDE.md, brand
 * artwork exception). Decorative, so hidden from screen readers.
 */
function DefaultPoster() {
	return (
		<div className={styles.poster} data-shape="default" aria-hidden="true">
			{/* biome-ignore lint/performance/noImgElement: a small static SVG, the same file as the favicon */}
			<img
				className={styles.defaultMark}
				src="/icon.svg"
				width={64}
				height={64}
				alt=""
				decoding="async"
			/>
		</div>
	);
}
