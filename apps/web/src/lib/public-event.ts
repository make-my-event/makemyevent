import "server-only";
import {
	type EventTheme,
	themeFromColumns,
	type AboutDoc,
	bookingOf,
	type FormField,
	isLinkKind,
	isSponsorSize,
	type LinkKind,
	readForm,
	type SponsorSize,
} from "@makemyevent/core";
import type { Person, Prisma, Tx } from "@makemyevent/db";
import { revalidateTag, unstable_cache } from "next/cache";
import { asUser, asVisitor } from "./db";
import { directoryChanged } from "./event-directory";
import { remembered } from "./shared-cache";

/**
 * An event as its public page shows it: what anyone with the link may see,
 * and nothing more. The join link, emails and guests' answers are never
 * selected here, so they can't reach the page by mistake.
 *
 * Read as a visitor, under row-level security: a draft is not found. The
 * team's preview of a draft reads the same shape as them (draftFor).
 *
 * Cached between requests, by event, for up to five minutes. Every write
 * that changes what the page shows calls publicPageChanged(id), so an edit
 * shows at once. Counts are not in here: placesTaken() reads them, a few
 * seconds old at most.
 */

export type PublicTicket = {
	id: string;
	name: string;
	description: string;
	/** Minor units, as a string: a bigint doesn't survive the cache. */
	priceMinor: string;
	/** A paid ticket's fee: "guest" pays it on top, or the "organizer". */
	feePaidBy: string;
	capacity: number | null;
	waitlistEnabled: boolean;
	/** Guests apply, and the host accepts or rejects; paid once accepted. */
	needsApproval: boolean;
	inviteOnly: boolean;
	closed: boolean;
	/** One place a booking, a group (one buyer, several passes) or a team. */
	booking: "one" | "group" | "team";
	/** The most one booking may take: 1 for one, a group's limit (50 with
	 * none set), a team's largest size. Places left can make it fewer. */
	maxPerPerson: number;
	/** A team's smallest size, the leader counted; 1 otherwise. */
	teamMin: number;
	/** Its own dates, ISO; null follows the event's registration window. */
	availableFrom: string | null;
	availableUntil: string | null;
	/** Left off the page outside those dates. */
	hideUnavailable: boolean;
	/** Beside its name: a short label and its dot's colour (1–5). */
	label: string | null;
	labelTone: number | null;
	/** Listed under this heading. */
	category: string | null;
	/** Crossed out beside the price; minor units as a string. */
	regularPriceMinor: string | null;
	/** Hidden until this ticket is sold out or closed. */
	showAfterTicketId: string | null;
	/** Shown only for these answers to one question (any_of or none_of). */
	showIfFieldId: string | null;
	showIfOp: string | null;
	showIfValues: string[];
};

/**
 * One name under Hosted by: the host, then co-host organizations that
 * accepted, then the event's admins. An organization has its page (handle)
 * and maybe a logo; a person has neither.
 */
export type PublicHost = {
	name: string;
	role: "host" | "cohost" | "admin";
	handle: string | null;
	/** A storage path, as logoPath: the page makes the address. */
	logoPath: string | null;
};

export type PublicEvent = {
	id: string;
	slug: string;
	title: string;
	status: "draft" | "published" | "completed" | "cancelled";
	listed: boolean;
	about: AboutDoc | null;
	format: "offline" | "online" | "hybrid";
	venueName: string | null;
	venueAddress: string | null;
	venueLat: number | null;
	venueLng: number | null;
	timeZone: string | null;
	/** ISO strings: a Date doesn't survive the cache. */
	startsAt: string | null;
	endsAt: string | null;
	registrationOpensAt: string | null;
	registrationClosesAt: string | null;
	registrationPaused: boolean;
	publishedAt: string | null;
	capacity: number | null;
	currency: string | null;
	posterPath: string | null;
	posterAlt: string | null;
	logoPath: string | null;
	links: { kind: LinkKind; url: string }[];
	/** Partners and sponsors, by tier; tiers without sponsors are left out. */
	sponsorTiers: PublicSponsorTier[];
	/** Post Event → Photos and recap; the page shows them once it ends. */
	recapVideoUrl: string | null;
	recapAlbumUrl: string | null;
	/** Event page colour (core EventTheme); null is the default page. */
	theme: EventTheme | null;
	tickets: PublicTicket[];
	hosts: PublicHost[];
	/** The hosting organization's page address, when an organization hosts it. */
	organizationHandle: string | null;
	/** The registration form, as the guest answers it. */
	form: FormField[];
	/** Guests choose a ticket before the questions. */
	ticketsFirst: boolean;
	/** A discount code is on and not ended: the page offers a code field. */
	hasCoupons: boolean;
	/** Its sub-events, by start time (none for most events). */
	subEvents: PublicSubEvent[];
	/** With public sub-events: whether it takes registrations itself too
	 * (20270124090000); off, its guests register in the sub-events. */
	mainRegistration: boolean;
	/** For a sub-event: the event it is part of, and the others in it. */
	partOf: PublicMainEvent | null;
};

/** A sub-event's main event, as its page shows it: a line and a short list. */
export type PublicMainEvent = {
	id: string;
	slug: string;
	title: string;
	/** Public listing: a sub-event follows it, in search and the sitemap. */
	listed: boolean;
	startsAt: string | null;
	endsAt: string | null;
	timeZone: string | null;
	/** Every sub-event of it a visitor sees, this one included. */
	events: PublicSubEvent[];
};

/**
 * One of a main event's sub-events, as its programme lists it
 * (20270121090000_sub_events): a visitor sees only published ones, and only
 * while the main event is public. Its own tickets, in brief: enough for the
 * row's price, team size and status, never its form or hosts.
 */
export type PublicSubEvent = {
	id: string;
	slug: string;
	title: string;
	/** A storage path, as PublicEvent's: the card makes the address. */
	posterPath: string | null;
	posterAlt: string | null;
	status: PublicEvent["status"];
	format: PublicEvent["format"];
	venueName: string | null;
	timeZone: string | null;
	startsAt: string | null;
	endsAt: string | null;
	registrationOpensAt: string | null;
	registrationClosesAt: string | null;
	registrationPaused: boolean;
	publishedAt: string | null;
	capacity: number | null;
	currency: string | null;
	tickets: {
		id: string;
		priceMinor: string;
		capacity: number | null;
		waitlistEnabled: boolean;
		inviteOnly: boolean;
		closed: boolean;
		booking: "one" | "group" | "team";
		teamMin: number;
		maxPerPerson: number;
		availableFrom: string | null;
		availableUntil: string | null;
		/** Shown only after another sells out: not counted in the price. */
		released: boolean;
	}[];
};

export type PublicSponsorTier = {
	id: string;
	name: string;
	size: SponsorSize;
	sponsors: {
		id: string;
		name: string;
		url: string | null;
		logoPath: string | null;
	}[];
};

const FIVE_MINUTES = 300;
/**
 * Part of every cache key: changed whenever PublicEvent gains or loses a
 * field, so a copy cached in the old shape is never served to code that
 * expects the new one.
 */
const SHAPE = "2027-01-01.4";
const eventTag = (id: string) => `public-event:${id}`;
const slugTag = (slug: string) => `public-slug:${slug}`;

function iso(value: Date | null): string | null {
	return value ? value.toISOString() : null;
}

async function read(
	tx: Tx,
	where: { slug: string } | { id: string },
): Promise<PublicEvent | null> {
	const event = await tx.event.findUnique({
		where,
		select: {
			id: true,
			slug: true,
			title: true,
			status: true,
			listed: true,
			about: true,
			format: true,
			venueName: true,
			venueAddress: true,
			venueLat: true,
			venueLng: true,
			timeZone: true,
			startsAt: true,
			endsAt: true,
			registrationOpensAt: true,
			registrationClosesAt: true,
			registrationPausedAt: true,
			publishedAt: true,
			capacity: true,
			currency: true,
			posterPath: true,
			posterAlt: true,
			logoPath: true,
			ticketsFirst: true,
			recapVideoUrl: true,
			recapAlbumUrl: true,
			themeFill: true,
			themeColor: true,
			themeColor2: true,
			themeAngle: true,
			parentId: true,
			mainRegistration: true,
			organization: { select: { handle: true } },
		},
	});
	if (!event) return null;
	// One at a time: a transaction is one connection, and the driver must
	// not be asked a second question before it has answered the first.
	const links = await tx.eventLink.findMany({
		where: { eventId: event.id },
		select: { kind: true, url: true },
		orderBy: { position: "asc" },
	});
	const sponsorTiers = await tx.eventSponsorTier.findMany({
		where: { eventId: event.id, sponsors: { some: {} } },
		orderBy: { position: "asc" },
		select: {
			id: true,
			name: true,
			size: true,
			sponsors: {
				orderBy: { position: "asc" },
				select: { id: true, name: true, url: true, logoPath: true },
			},
		},
	});
	const ticketTypes = await tx.ticketType.findMany({
		where: { eventId: event.id },
		select: {
			id: true,
			name: true,
			description: true,
			priceMinor: true,
			feePaidBy: true,
			capacity: true,
			waitlistEnabled: true,
			needsApproval: true,
			inviteOnly: true,
			closedAt: true,
			maxPerPerson: true,
			booking: true,
			teamMin: true,
			teamMax: true,
			availableFrom: true,
			availableUntil: true,
			hideUnavailable: true,
			label: true,
			labelTone: true,
			category: true,
			regularPriceMinor: true,
			showAfterTicketId: true,
			showIfFieldId: true,
			showIfOp: true,
			showIfValues: true,
		},
		orderBy: [{ position: "asc" }, { createdAt: "asc" }],
	});
	const formFields = await tx.formField.findMany({
		where: { eventId: event.id, archivedAt: null },
		orderBy: { position: "asc" },
		select: {
			id: true,
			kind: true,
			core: true,
			label: true,
			placeholder: true,
			help: true,
			required: true,
			settings: true,
			showIf: true,
		},
	});
	const hosts = await tx.$queryRaw<
		{
			name: string;
			role: string;
			handle: string | null;
			logo_path: string | null;
		}[]
	>`
		SELECT name, role, handle, logo_path
		FROM app.public_hosts(${event.id}::uuid)
	`;
	const coupons = await tx.$queryRaw<{ on: boolean }[]>`
		SELECT app.event_has_coupons(${event.id}::uuid) AS on
	`;
	const subs = await subEventsOf(tx, event.id);
	// A sub-event: its main event (public, or this one wouldn't be), which
	// lends its colour when this one has none, and the others in it.
	const main = event.parentId
		? await tx.event.findUnique({
				where: { id: event.parentId },
				select: {
					id: true,
					slug: true,
					title: true,
					listed: true,
					startsAt: true,
					endsAt: true,
					timeZone: true,
					themeFill: true,
					themeColor: true,
					themeColor2: true,
					themeAngle: true,
					// The others in it, in the same query.
					subEvents: SUB_EVENTS,
				},
			})
		: null;
	const form = readForm(formFields);
	return {
		id: event.id,
		slug: event.slug,
		title: event.title,
		status: event.status as PublicEvent["status"],
		listed: event.listed,
		about: (event.about as AboutDoc | null) ?? null,
		format: event.format as PublicEvent["format"],
		venueName: event.venueName,
		venueAddress: event.venueAddress,
		venueLat: event.venueLat,
		venueLng: event.venueLng,
		timeZone: event.timeZone,
		startsAt: iso(event.startsAt),
		endsAt: iso(event.endsAt),
		registrationOpensAt: iso(event.registrationOpensAt),
		registrationClosesAt: iso(event.registrationClosesAt),
		registrationPaused: event.registrationPausedAt !== null,
		publishedAt: iso(event.publishedAt),
		capacity: event.capacity === null ? null : Number(event.capacity),
		currency: event.currency,
		posterPath: event.posterPath,
		recapVideoUrl: event.recapVideoUrl,
		recapAlbumUrl: event.recapAlbumUrl,
		theme: themeFromColumns(event) ?? (main ? themeFromColumns(main) : null),
		posterAlt: event.posterAlt,
		logoPath: event.logoPath,
		links: links.flatMap((link) =>
			isLinkKind(link.kind) ? [{ kind: link.kind, url: link.url }] : [],
		),
		sponsorTiers: sponsorTiers.map((tier) => ({
			id: tier.id,
			name: tier.name,
			size: isSponsorSize(tier.size) ? tier.size : "medium",
			sponsors: tier.sponsors.map((sponsor) => ({
				id: sponsor.id,
				name: sponsor.name,
				url: sponsor.url,
				logoPath: sponsor.logoPath,
			})),
		})),
		tickets: ticketTypes.map((t) => ({
			id: t.id,
			name: t.name,
			description: t.description,
			priceMinor: t.priceMinor.toString(),
			feePaidBy: t.feePaidBy,
			capacity: t.capacity === null ? null : Number(t.capacity),
			waitlistEnabled: t.waitlistEnabled,
			needsApproval: t.needsApproval,
			inviteOnly: t.inviteOnly,
			closed: t.closedAt !== null,
			booking: bookingOf(t.booking),
			maxPerPerson:
				t.booking === "group"
					? (t.maxPerPerson ?? 50)
					: t.booking === "team"
						? (t.teamMax ?? 1)
						: 1,
			teamMin: t.booking === "team" ? (t.teamMin ?? 1) : 1,
			availableFrom: iso(t.availableFrom),
			availableUntil: iso(t.availableUntil),
			hideUnavailable: t.hideUnavailable,
			label: t.label,
			labelTone: t.labelTone,
			category: t.category,
			regularPriceMinor: t.regularPriceMinor?.toString() ?? null,
			showAfterTicketId: t.showAfterTicketId,
			showIfFieldId: t.showIfFieldId,
			showIfOp: t.showIfOp,
			showIfValues: t.showIfValues,
		})),
		hosts: hosts.flatMap((h) =>
			h.role === "host" || h.role === "cohost" || h.role === "admin"
				? [
						{
							name: h.name,
							role: h.role,
							handle: h.handle,
							logoPath: h.logo_path,
						},
					]
				: [],
		),
		organizationHandle: event.organization?.handle ?? null,
		form: form.ok ? form.fields : [],
		ticketsFirst: event.ticketsFirst,
		hasCoupons: coupons[0]?.on === true,
		subEvents: subs,
		mainRegistration: event.mainRegistration,
		partOf: main
			? {
					id: main.id,
					slug: main.slug,
					title: main.title,
					listed: main.listed,
					startsAt: iso(main.startsAt),
					endsAt: iso(main.endsAt),
					timeZone: main.timeZone,
					events: main.subEvents.map(toSubEvent),
				}
			: null,
	};
}

/** A main event's sub-events a visitor sees, by time: one query, through
 * the (parent_id, starts_at) index, with their tickets in brief. */
const SUB_EVENT = {
	id: true,
	slug: true,
	title: true,
	posterPath: true,
	posterAlt: true,
	status: true,
	format: true,
	venueName: true,
	timeZone: true,
	startsAt: true,
	endsAt: true,
	registrationOpensAt: true,
	registrationClosesAt: true,
	registrationPausedAt: true,
	publishedAt: true,
	capacity: true,
	currency: true,
	ticketTypes: {
		select: {
			id: true,
			priceMinor: true,
			capacity: true,
			waitlistEnabled: true,
			inviteOnly: true,
			closedAt: true,
			booking: true,
			teamMin: true,
			teamMax: true,
			maxPerPerson: true,
			availableFrom: true,
			availableUntil: true,
			showAfterTicketId: true,
		},
		orderBy: [{ position: "asc" }, { createdAt: "asc" }],
	},
} satisfies Prisma.EventSelect;

const SUB_EVENTS = {
	orderBy: [{ startsAt: { sort: "asc", nulls: "last" } }, { title: "asc" }],
	select: SUB_EVENT,
} satisfies Prisma.Event$subEventsArgs;

type SubEventRow = Prisma.EventGetPayload<{ select: typeof SUB_EVENT }>;

async function subEventsOf(tx: Tx, mainId: string): Promise<PublicSubEvent[]> {
	const subs = await tx.event.findMany({
		...SUB_EVENTS,
		where: { parentId: mainId },
	});
	return subs.map(toSubEvent);
}

function toSubEvent(sub: SubEventRow): PublicSubEvent {
	return {
		id: sub.id,
		slug: sub.slug,
		title: sub.title,
		posterPath: sub.posterPath,
		posterAlt: sub.posterAlt,
		status: sub.status as PublicEvent["status"],
		format: sub.format as PublicEvent["format"],
		venueName: sub.venueName,
		timeZone: sub.timeZone,
		startsAt: iso(sub.startsAt),
		endsAt: iso(sub.endsAt),
		registrationOpensAt: iso(sub.registrationOpensAt),
		registrationClosesAt: iso(sub.registrationClosesAt),
		registrationPaused: sub.registrationPausedAt !== null,
		publishedAt: iso(sub.publishedAt),
		capacity: sub.capacity === null ? null : Number(sub.capacity),
		currency: sub.currency,
		tickets: sub.ticketTypes.map((t) => ({
			id: t.id,
			priceMinor: t.priceMinor.toString(),
			capacity: t.capacity === null ? null : Number(t.capacity),
			waitlistEnabled: t.waitlistEnabled,
			inviteOnly: t.inviteOnly,
			closed: t.closedAt !== null,
			booking: bookingOf(t.booking),
			teamMin: t.booking === "team" ? (t.teamMin ?? 1) : 1,
			maxPerPerson:
				t.booking === "group"
					? (t.maxPerPerson ?? 50)
					: t.booking === "team"
						? (t.teamMax ?? 1)
						: 1,
			availableFrom: iso(t.availableFrom),
			availableUntil: iso(t.availableUntil),
			released: t.showAfterTicketId !== null,
		})),
	};
}

/**
 * A published (or cancelled) event by its address, as anyone sees it. Two
 * cache entries: the address to the event (cleared when the address or the
 * status changes), then the event itself (cleared by any edit, which knows
 * the event's id).
 */
export async function publicEvent(slug: string): Promise<PublicEvent | null> {
	const id = await publicId(slug);
	if (!id) return null;
	// A main event's page shows its sub-events, and a sub-event's page its
	// main event and the others: the entry clears when any of them changes.
	const family = await familyOf(id);
	const found = await unstable_cache(
		() => asVisitor((tx) => read(tx, { id })),
		["public-event", SHAPE, id],
		{
			revalidate: FIVE_MINUTES,
			tags: [eventTag(id), ...family.filter((f) => f !== id).map(eventTag)],
		},
	)();
	// The address moved on since the first entry was made.
	return found?.slug === slug ? found : null;
}

/**
 * The event at an address: its id, or null for none. A draft's too (only
 * the id, from app.event_id_at): its page is then read as a visitor, finds
 * nothing, and that answer is filed under the id, so publishing it, or its
 * main event, clears it.
 */
function publicId(slug: string): Promise<string | null> {
	return unstable_cache(
		() =>
			asVisitor(async (tx) => {
				const rows = await tx.$queryRaw<{ id: string | null }[]>`
					SELECT app.event_id_at(${slug}) AS id
				`;
				return rows[0]?.id ?? null;
			}),
		["public-slug", "v2", slug],
		{ revalidate: FIVE_MINUTES, tags: [slugTag(slug)] },
	)();
}

/**
 * An event's main event and every sub-event of it (app.event_family): ids
 * only, for the page cache's tags. Cleared with the event; a sibling added
 * later is in it within a minute (adding one clears the main event's page
 * at once).
 */
function familyOf(id: string): Promise<string[]> {
	return unstable_cache(
		() =>
			asVisitor(async (tx) => {
				const rows = await tx.$queryRaw<{ ids: string[] | null }[]>`
					SELECT app.event_family(${id}::uuid) AS ids
				`;
				return rows[0]?.ids ?? [];
			}),
		["public-family", id],
		{ revalidate: 60, tags: [eventTag(id)] },
	)();
}

/** The same shape for the team's preview of a draft, read as them, never cached. */
export function draftFor(
	person: Person,
	slug: string,
): Promise<PublicEvent | null> {
	return asUser(person, (tx) => read(tx, { slug }));
}

/**
 * Call after any write that changes what the public page shows: the event's
 * fields, its tickets, its form, its team, its status. The old address too,
 * when the slug changed.
 */
export function publicPageChanged(eventId: string, ...slugs: string[]): void {
	revalidateTag(eventTag(eventId));
	// Its card in the events directory, too.
	directoryChanged();
	for (const slug of slugs) revalidateTag(slugTag(slug));
}

/** The same, for a write that knows only the address (the team's changes). */
export async function publicPageChangedAt(slug: string): Promise<void> {
	const id = await publicId(slug);
	if (id) revalidateTag(eventTag(id));
	directoryChanged();
}

export type PlacesTaken = {
	/** Confirmed places across every ticket. */
	total: number;
	/** By ticket id. */
	byTicket: Record<string, number>;
};

function isPlaces(value: unknown): value is PlacesTaken {
	return (
		typeof value === "object" &&
		value !== null &&
		typeof (value as PlacesTaken).total === "number" &&
		typeof (value as PlacesTaken).byTicket === "object"
	);
}

/**
 * Confirmed places in every sub-event of a main event, by sub-event: one read
 * of their tickets' kept counts, shared by every server for five seconds,
 * never one query per sub-event.
 */
export function subEventPlaces(
	mainId: string,
): Promise<Record<string, PlacesTaken>> {
	return remembered(
		`sub-places:${mainId}`,
		5_000,
		(value): value is Record<string, PlacesTaken> =>
			typeof value === "object" &&
			value !== null &&
			Object.values(value).every(isPlaces),
		() =>
			asVisitor(async (tx) => {
				const rows = await tx.ticketType.findMany({
					where: { event: { parentId: mainId } },
					select: { id: true, eventId: true, registeredCount: true },
				});
				const out: Record<string, PlacesTaken> = {};
				for (const row of rows) {
					const held = Number(row.registeredCount);
					const places = out[row.eventId] ?? { total: 0, byTicket: {} };
					places.byTicket[row.id] = held;
					places.total += held;
					out[row.eventId] = places;
				}
				return out;
			}),
	);
}

/**
 * Confirmed places, from the counts a trigger keeps on each ticket: a read
 * of a few rows, never a count of registrations, and shared by every server
 * for five seconds.
 */
export function placesTaken(eventId: string): Promise<PlacesTaken> {
	return remembered(`places:${eventId}`, 5_000, isPlaces, () =>
		asVisitor(async (tx) => {
			const rows = await tx.ticketType.findMany({
				where: { eventId },
				select: { id: true, registeredCount: true },
			});
			const byTicket: Record<string, number> = {};
			let total = 0;
			for (const row of rows) {
				const held = Number(row.registeredCount);
				byTicket[row.id] = held;
				total += held;
			}
			return { total, byTicket };
		}),
	);
}
