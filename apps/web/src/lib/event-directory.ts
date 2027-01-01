import "server-only";
import { createHash } from "node:crypto";
import {
	DIRECTORY_DEFAULTS,
	DIRECTORY_PAGE_SIZE,
	type DirectoryFilters,
} from "@makemyevent/core";
import { Prisma } from "@makemyevent/db";
import { revalidateTag, unstable_cache } from "next/cache";
import { asVisitor } from "./db";
import { remembered } from "./shared-cache";

/**
 * The public events directory (/events): listed events anyone may open, a
 * page at a time.
 *
 * Read as a visitor, under row-level security, so a draft can never appear,
 * and only listed, published events are asked for. One query per page,
 * filtered, ordered and paged in the database on events(listed, starts_at);
 * cached between requests for a minute by its filters, and cleared at once
 * when an event's public page changes (publicPageChanged calls
 * directoryChanged).
 *
 * Places taken are not part of that minute-old answer: the cards' Open, Few
 * left and Sold out come from directoryTickets(), one read for the whole
 * page, a few seconds old at most.
 */

const ONE_MINUTE = 60;
const FIVE_MINUTES = 300;
const TAG = "event-directory";

export type DirectoryEvent = {
	id: string;
	slug: string;
	title: string;
	format: "offline" | "online" | "hybrid";
	venueName: string | null;
	venueCity: string | null;
	timeZone: string | null;
	/** ISO strings: a Date doesn't survive the cache. */
	startsAt: string;
	endsAt: string | null;
	publishedAt: string | null;
	registrationOpensAt: string | null;
	registrationClosesAt: string | null;
	registrationPaused: boolean;
	capacity: number | null;
	currency: string | null;
	posterPath: string | null;
	posterAlt: string | null;
	/** The host's display name; null if their account is gone. */
	host: string | null;
	/** Its sub-events anyone may open ("19 events" on the card); 0 for most. */
	subEvents: number;
};

export type DirectoryPage = {
	events: DirectoryEvent[];
	/** Every event the filters match, across all pages. */
	total: number;
};

type Row = {
	id: string;
	slug: string;
	title: string;
	format: string;
	venue_name: string | null;
	venue_city: string | null;
	time_zone: string | null;
	starts_at: Date;
	ends_at: Date | null;
	published_at: Date | null;
	registration_opens_at: Date | null;
	registration_closes_at: Date | null;
	paused: boolean;
	capacity: bigint | null;
	currency: string | null;
	poster_path: string | null;
	poster_alt: string | null;
	host: string | null;
	sub_events: bigint;
	total: bigint;
};

const iso = (value: Date | null) => (value ? value.toISOString() : null);

/** "50%_off" matches itself, not any text: LIKE's wildcards escaped. */
function contains(text: string): string {
	return `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** How long a finished event stays under Past, in days. */
export const PAST_DAYS = 7;

function whereFor(
	filters: DirectoryFilters,
	organizationId: string | null,
): Prisma.Sql {
	const parts: Prisma.Sql[] = [
		Prisma.sql`e.listed`,
		// A main event stands for its sub-events: they are on its page, so
		// nineteen cards for one fest never flood the list.
		Prisma.sql`e.parent_id IS NULL`,
		Prisma.sql`e.status IN ('published', 'completed')`,
		Prisma.sql`e.starts_at IS NOT NULL`,
	];

	// Upcoming includes an event under way: it ends in the future.
	// One marked completed is past, even before its end date. Past shows
	// only the last PAST_DAYS: a recent event's page, not an archive.
	parts.push(
		filters.time === "past"
			? Prisma.sql`(coalesce(e.ends_at, e.starts_at) < now() OR e.status = 'completed')
				AND coalesce(e.ends_at, e.starts_at) >= now() - make_interval(days => ${PAST_DAYS}::int)`
			: Prisma.sql`coalesce(e.ends_at, e.starts_at) >= now() AND e.status = 'published'`,
	);

	// On the event's own calendar: "this weekend" in Kochi is Kochi's
	// Saturday and Sunday. Weeks start on Monday (date_trunc's ISO week).
	if (filters.range === "weekend")
		parts.push(Prisma.sql`
			(e.starts_at AT TIME ZONE z.tz)
				< date_trunc('week', now() AT TIME ZONE z.tz) + interval '7 days'
			AND (coalesce(e.ends_at, e.starts_at) AT TIME ZONE z.tz)
				>= date_trunc('week', now() AT TIME ZONE z.tz) + interval '5 days'`);
	if (filters.range === "month")
		parts.push(Prisma.sql`
			(e.starts_at AT TIME ZONE z.tz)
				< date_trunc('month', now() AT TIME ZONE z.tz) + interval '1 month'`);

	// Hybrid events are both.
	if (filters.format === "in-person")
		parts.push(Prisma.sql`e.format IN ('offline', 'hybrid')`);
	if (filters.format === "online")
		parts.push(Prisma.sql`e.format IN ('online', 'hybrid')`);

	if (filters.city)
		parts.push(Prisma.sql`lower(e.venue_city) = lower(${filters.city})`);

	// What a guest can pick: tickets that are neither closed nor invite-only.
	if (filters.price === "free") parts.push(Prisma.sql`p.min_price = 0`);
	if (filters.price === "paid") parts.push(Prisma.sql`p.max_price > 0`);

	if (filters.available)
		parts.push(Prisma.sql`
			p.room AND (e.capacity IS NULL OR p.taken < e.capacity)`);

	if (filters.q) {
		const like = contains(filters.q);
		parts.push(Prisma.sql`(
			e.title ILIKE ${like}
			OR e.venue_city ILIKE ${like}
			OR e.venue_name ILIKE ${like}
			OR e.venue_address ILIKE ${like}
			OR EXISTS (
				SELECT 1 FROM app.public_hosts(e.id) h WHERE h.name ILIKE ${like}
			)
		)`);
	}
	// One organization's page lists its own events, and those it accepted
	// to co-host (event_cohosts, found by its (organization_id, status)
	// index).
	if (organizationId)
		parts.push(Prisma.sql`(
			e.organization_id = ${organizationId}::uuid
			OR e.id IN (
				SELECT c.event_id FROM event_cohosts c
				WHERE c.organization_id = ${organizationId}::uuid
					AND c.status = 'accepted'
			)
		)`);
	return Prisma.join(parts, " AND ");
}

/** The order, on the table alias given (a fixed name, never input). */
function orderFor(filters: DirectoryFilters, alias: "e" | "q"): Prisma.Sql {
	const a = Prisma.raw(alias);
	if (filters.sort === "newest")
		return Prisma.sql`${a}.published_at DESC NULLS LAST, ${a}.id`;
	// Past events: the most recent first.
	return filters.time === "past"
		? Prisma.sql`${a}.starts_at DESC, ${a}.id`
		: Prisma.sql`${a}.starts_at ASC, ${a}.id`;
}

async function readPage(
	filters: DirectoryFilters,
	organizationId: string | null = null,
): Promise<DirectoryPage> {
	const offset = (filters.page - 1) * DIRECTORY_PAGE_SIZE;
	const rows = await asVisitor(
		(tx) => tx.$queryRaw<Row[]>`
		SELECT q.*, h.name AS host, s.n AS sub_events
		FROM (
			SELECT
				e.id, e.slug, e.title, e.format, e.venue_name, e.venue_city,
				e.time_zone, e.starts_at, e.ends_at, e.published_at,
				e.registration_opens_at, e.registration_closes_at,
				e.registration_paused_at IS NOT NULL AS paused,
				e.capacity, e.currency, e.poster_path, e.poster_alt,
				count(*) OVER () AS total
			FROM events e
			CROSS JOIN LATERAL (SELECT coalesce(e.time_zone, 'UTC') AS tz) z
			CROSS JOIN LATERAL (
				SELECT
					min(t.price_minor) FILTER (WHERE t.open) AS min_price,
					max(t.price_minor) FILTER (WHERE t.open) AS max_price,
					coalesce(sum(t.registered_count), 0) AS taken,
					coalesce(bool_or(t.open AND (
						t.capacity IS NULL OR t.registered_count < t.capacity
					)), false) AS room
				FROM (
					SELECT price_minor, registered_count, capacity,
						NOT invite_only AND closed_at IS NULL AS open
					FROM ticket_types WHERE event_id = e.id
				) t
			) p
			WHERE ${whereFor(filters, organizationId)}
			ORDER BY ${orderFor(filters, "e")}
			LIMIT ${DIRECTORY_PAGE_SIZE} OFFSET ${offset}
		) q
		LEFT JOIN LATERAL (
			SELECT name FROM app.public_hosts(q.id) LIMIT 1
		) h ON true
		-- Only the page's own events, through the (parent_id, starts_at)
		-- index; row-level security leaves out drafts.
		CROSS JOIN LATERAL (
			SELECT count(*) AS n FROM events c WHERE c.parent_id = q.id
		) s
		ORDER BY ${orderFor(filters, "q")}
	`,
	);
	return {
		total: rows[0] ? Number(rows[0].total) : 0,
		events: rows.map((r) => ({
			id: r.id,
			slug: r.slug,
			title: r.title,
			format: (["offline", "online", "hybrid"].includes(r.format)
				? r.format
				: "offline") as DirectoryEvent["format"],
			venueName: r.venue_name,
			venueCity: r.venue_city,
			timeZone: r.time_zone,
			startsAt: r.starts_at.toISOString(),
			endsAt: iso(r.ends_at),
			publishedAt: iso(r.published_at),
			registrationOpensAt: iso(r.registration_opens_at),
			registrationClosesAt: iso(r.registration_closes_at),
			registrationPaused: r.paused,
			capacity: r.capacity === null ? null : Number(r.capacity),
			currency: r.currency,
			posterPath: r.poster_path,
			posterAlt: r.poster_alt,
			host: r.host,
			subEvents: Number(r.sub_events),
		})),
	};
}

/**
 * A page of the directory. The view isn't part of the key: grid and
 * compact show the same events.
 */
export function directoryPage(
	filters: DirectoryFilters,
): Promise<DirectoryPage> {
	const key = { ...filters, view: "grid" };
	return unstable_cache(
		() => readPage(filters),
		["event-directory", JSON.stringify(key)],
		{ revalidate: ONE_MINUTE, tags: [TAG] },
	)();
}

/**
 * An organization's events for its page (/{handle}), by the directory's own
 * rules: listed and published, upcoming soonest first, or past from the
 * last PAST_DAYS, most recent first. Found through the
 * (organization_id, starts_at) index; cleared with the directory.
 */
export function organizationEvents(
	organizationId: string,
	time: DirectoryFilters["time"],
): Promise<DirectoryPage> {
	const filters: DirectoryFilters = { ...DIRECTORY_DEFAULTS, time };
	return unstable_cache(
		() => readPage(filters, organizationId),
		["organization-events", organizationId, time],
		{ revalidate: ONE_MINUTE, tags: [TAG] },
	)();
}

/**
 * The cities with upcoming listed events, most events first, for the City
 * filter. The same spelling counts once whatever its case.
 */
export function directoryCities(): Promise<string[]> {
	return unstable_cache(
		() =>
			asVisitor(async (tx) => {
				const rows = await tx.$queryRaw<{ city: string }[]>`
					SELECT min(e.venue_city) AS city
					FROM events e
					WHERE e.listed AND e.status = 'published' AND e.parent_id IS NULL
						AND e.venue_city IS NOT NULL
						AND e.starts_at IS NOT NULL
						AND coalesce(e.ends_at, e.starts_at) >= now()
					GROUP BY lower(e.venue_city)
					ORDER BY count(*) DESC, lower(e.venue_city)
					LIMIT 40
				`;
				return rows.map((r) => r.city);
			}),
		["event-directory-cities"],
		{ revalidate: FIVE_MINUTES, tags: [TAG] },
	)();
}

/** The most event pages one sitemap lists (the protocol's own limit). */
const SITEMAP_MAX = 50_000;

/**
 * The event pages search engines may index, for the sitemap: listed and
 * published or completed, the same rule as the page's own robots tag
 * (event/[slug]/page.tsx). Newest first, so if the cap is ever reached the
 * oldest drop off. Found through the (listed, starts_at) index; cached for
 * an hour and cleared with the directory when an event changes.
 */
export function sitemapEvents(): Promise<
	{ slug: string; updatedAt: string }[]
> {
	return unstable_cache(
		() =>
			asVisitor(async (tx) => {
				// A sub-event follows its main event's Public listing (its own
				// is not asked for): every event of a listed fest has its page
				// here, though only the main event is in the directory.
				const rows = await tx.$queryRaw<{ slug: string; updated_at: Date }[]>`
					SELECT slug, updated_at FROM (
						SELECT e.slug, e.updated_at, e.starts_at, e.id
						FROM events e
						WHERE e.listed AND e.parent_id IS NULL
							AND e.status IN ('published', 'completed')
						UNION ALL
						SELECT c.slug, c.updated_at, c.starts_at, c.id
						FROM events m
						JOIN events c ON c.parent_id = m.id
						WHERE m.listed AND m.parent_id IS NULL
							AND m.status IN ('published', 'completed')
							AND c.status IN ('published', 'completed')
					) x
					ORDER BY starts_at DESC NULLS LAST, id
					LIMIT ${SITEMAP_MAX}
				`;
				return rows.map((r) => ({
					slug: r.slug,
					updatedAt: r.updated_at.toISOString(),
				}));
			}),
		["sitemap-events"],
		{ revalidate: 3600, tags: [TAG] },
	)();
}

/**
 * The organization pages search engines may index, for the sitemap: those
 * listing an event right now, by the same rules as their page (upcoming, or
 * past in the last PAST_DAYS), so the sitemap and the page's robots tag
 * agree ([handle]/page.tsx). Cached for an hour, cleared with the directory.
 */
export function sitemapOrganizations(): Promise<{ handle: string }[]> {
	return unstable_cache(
		() =>
			asVisitor(
				(tx) =>
					tx.$queryRaw<{ handle: string }[]>`
					SELECT o.handle
					FROM organizations o
					WHERE EXISTS (
						SELECT 1 FROM events e
						WHERE e.organization_id = o.id
							AND e.listed
							AND e.parent_id IS NULL
							AND e.starts_at IS NOT NULL
							AND (
								(coalesce(e.ends_at, e.starts_at) >= now() AND e.status = 'published')
								OR (
									e.status IN ('published', 'completed')
									AND (coalesce(e.ends_at, e.starts_at) < now() OR e.status = 'completed')
									AND coalesce(e.ends_at, e.starts_at)
										>= now() - make_interval(days => ${PAST_DAYS}::int)
								)
							)
					)
					ORDER BY o.handle
					LIMIT ${SITEMAP_MAX}
				`,
			),
		["sitemap-organizations"],
		{ revalidate: 3600, tags: [TAG] },
	)();
}

export type DirectoryTicket = {
	eventId: string;
	/** Minor units, as a string: a bigint doesn't survive JSON. */
	priceMinor: string;
	capacity: number | null;
	waitlistEnabled: boolean;
	inviteOnly: boolean;
	closed: boolean;
	/** Confirmed places, from the count a trigger keeps on the ticket. */
	taken: number;
	/** Its own dates, ISO; null follows the event's registration window. */
	availableFrom: string | null;
	availableUntil: string | null;
};

function isTickets(value: unknown): value is DirectoryTicket[] {
	return (
		Array.isArray(value) &&
		value.every(
			(t) =>
				typeof t === "object" &&
				t !== null &&
				typeof (t as DirectoryTicket).eventId === "string" &&
				typeof (t as DirectoryTicket).taken === "number",
		)
	);
}

/**
 * The tickets of a page's events with their places taken: one read for the
 * whole page, shared by every server for five seconds.
 */
export function directoryTickets(
	eventIds: readonly string[],
): Promise<DirectoryTicket[]> {
	if (eventIds.length === 0) return Promise.resolve([]);
	const ids = [...eventIds].sort();
	const key = createHash("sha256").update(ids.join(",")).digest("hex");
	return remembered(`directory-tickets:${key}`, 5_000, isTickets, () =>
		asVisitor(async (tx) => {
			const rows = await tx.ticketType.findMany({
				where: { eventId: { in: ids } },
				select: {
					eventId: true,
					priceMinor: true,
					capacity: true,
					waitlistEnabled: true,
					inviteOnly: true,
					closedAt: true,
					registeredCount: true,
					availableFrom: true,
					availableUntil: true,
				},
			});
			return rows.map((t) => ({
				eventId: t.eventId,
				priceMinor: t.priceMinor.toString(),
				capacity: t.capacity === null ? null : Number(t.capacity),
				waitlistEnabled: t.waitlistEnabled,
				inviteOnly: t.inviteOnly,
				closed: t.closedAt !== null,
				taken: Number(t.registeredCount),
				availableFrom: t.availableFrom?.toISOString() ?? null,
				availableUntil: t.availableUntil?.toISOString() ?? null,
			}));
		}),
	);
}

/** Call when a listed event's card may have changed. */
export function directoryChanged(): void {
	revalidateTag(TAG);
}
