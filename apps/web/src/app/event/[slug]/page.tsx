import type { AboutNode } from "@makemyevent/core";
import {
	feeFor,
	formatRupees,
	PLATFORMS,
	percentOff,
	SHOW_IF_OPS,
	type ShowIfOp,
	eventThemeCss,
	googleCalendarUrl,
	outlookCalendarUrl,
} from "@makemyevent/core";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { LinkKindIcon } from "@/app/dashboard/[event]/edit/link-icons";
import backdrop from "@/app/dashboard/backdrop.module.css";
import { Brand } from "@/components/brand";
import { GlobeIcon, PinIcon } from "@/components/icons";
import { cashfreeMode } from "@/lib/cashfree";
import { siteUrl } from "@/lib/site";
import { posterShape } from "@/lib/poster-shape";
import {
	draftFor,
	type PublicEvent,
	placesTaken,
	publicEvent,
	subEventPlaces,
} from "@/lib/public-event";
import { imageUrl } from "@/lib/storage";
import { getCurrentUser } from "@/lib/supabase/identity";
import { turnstileSiteKey } from "@/lib/turnstile";
import { AboutFold } from "./about-fold";
import { AboutView } from "./about-view";
import styles from "./event-page.module.css";
import { LocationMap } from "./location-map";
import { Poster } from "./poster";
import { RegisterJump } from "./register-jump";
import { type CardTicket, RegistrationCard } from "./registration-card";
import { eventState, releases, ticketState } from "./registration-state";
import { eventJsonLd } from "./structured-data";
import { eventWhen, shortWhen } from "./when";
import { AddToCalendar } from "./add-to-calendar";
import { calendarEventOf, eventSummary } from "./event-calendar";
import { openCoupon } from "./open-coupon";
import { openInvite } from "./open-invite";
import { formatMoney } from "@/lib/money";
import { HostedBy } from "./hosted-by";
import { Sponsors } from "./sponsors";
import { MoreIn, Programme } from "./programme";
import { subEventRow } from "./sub-event-row";

/**
 * An event's public page: /event/{slug}. Nothing of the site around it, only
 * the event: someone who opened a shared link came to register.
 *
 *   wide    [ ticket strip ]  [ Register ]
 *           [ About        ]
 *           [ Location     ]
 *   phone   ticket strip, Register, About, Location
 *
 * The ticket strip is a ticket on its side: the poster, small and whole
 * (square or 4:5, never cropped), a notched tear line, then the title, who
 * hosts it, when and where side by side, and the event's links. On a phone
 * the poster sits beside the title instead. Each column grows on its own,
 * so a long form or a long About never stretches the other side.
 *
 * Anyone sees a published event (and a cancelled one, saying so). A draft is
 * "not found" to everyone except its team, who see it as a preview with a
 * bar saying only they can. The page reads as a visitor (row-level
 * security), from a cache every edit clears; only the team's preview reads
 * as the signed-in person, and only after the visitor read found nothing.
 */

type Props = { params: Promise<{ slug: string }> };
type PageProps = Props & {
	searchParams: Promise<Record<string, string | string[] | undefined>>;
};

async function load(
	slug: string,
): Promise<{ event: PublicEvent; preview: boolean } | null> {
	const found = await publicEvent(slug);
	if (found) return { event: found, preview: false };
	const user = await getCurrentUser();
	if (!user) return null;
	const draft = await draftFor(user, slug);
	return draft ? { event: draft, preview: true } : null;
}

const pageUrl = (slug: string) => siteUrl(`/event/${encodeURIComponent(slug)}`);

/** A sub-event's card poster: the storage's small copy, as stored. */
function cardPoster(sub: {
	posterPath: string | null;
	posterAlt: string | null;
}) {
	if (!sub.posterPath) return null;
	return {
		src: imageUrl(`${sub.posterPath}-540.webp`),
		alt: sub.posterAlt ?? "",
		square: posterShape(sub.posterPath) === "square",
	};
}

function posterOf(event: PublicEvent) {
	if (!event.posterPath) return null;
	const shape = posterShape(event.posterPath);
	return {
		shape,
		height: shape === "square" ? 1080 : 1350,
		small: imageUrl(`${event.posterPath}-540.webp`),
		large: imageUrl(`${event.posterPath}-1080.webp`),
	};
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
	const { slug } = await params;
	const found = await load(slug);
	if (!found) return { title: "Event not found", robots: { index: false } };
	const { event, preview } = found;
	const poster = posterOf(event);
	const description = eventSummary(event) || `${event.title} on MakeMyEvent.`;
	return {
		title: event.title,
		description,
		alternates: { canonical: pageUrl(event.slug) },
		// Only a listed, published (or completed) event is for search engines;
		// one shared by link alone, a draft, or a cancelled one is not. A
		// sub-event follows its main event's Public listing.
		robots:
			!preview &&
			(event.partOf ? event.partOf.listed : event.listed) &&
			(event.status === "published" || event.status === "completed")
				? { index: true, follow: true }
				: { index: false, follow: false },
		openGraph: {
			type: "website",
			title: event.title,
			description,
			url: pageUrl(event.slug),
			...(poster
				? {
						images: [
							{
								url: poster.large,
								width: 1080,
								height: poster.height,
								alt: event.posterAlt ?? "",
							},
						],
					}
				: {}),
		},
		twitter: { card: poster ? "summary_large_image" : "summary" },
	};
}

const priceText = (priceMinor: string, currency: string | null) =>
	priceMinor === "0" ? "Free" : formatMoney(priceMinor, currency);

/** Whether paid tickets can be bought here: Cashfree set up, and rightly. */
function paymentsOn(): boolean {
	try {
		return cashfreeMode() !== null;
	} catch {
		return false;
	}
}

/**
 * A paid ticket's sums, from its price and who pays the fee (feeFor in
 * packages/core). Only shown: checkout works them out again in the
 * database, and those are the ones charged.
 */
function payOf(
	t: PublicEvent["tickets"][number],
	currency: string | null,
	/** With a discount code: its price, in paise, as text. */
	codePrice?: string,
): CardTicket["pay"] {
	const price = codePrice ?? t.priceMinor;
	if (price === "0" || (currency ?? "INR") !== "INR") return null;
	const fee = feeFor(
		BigInt(price),
		t.feePaidBy === "organizer" ? "organizer" : "guest",
	);
	// One ticket's; a group pays each of them per ticket.
	return {
		priceMinor: fee.price.toString(),
		feeMinor: t.feePaidBy === "organizer" ? null : fee.fee.toString(),
		listMinor: codePrice === undefined ? null : t.priceMinor,
	};
}

/** Beside "Register": "Free", "₹500", or "From ₹200" when tickets differ. */
function priceSummary(event: PublicEvent): string {
	const prices = [...new Set(event.tickets.map((t) => t.priceMinor))];
	if (prices.length === 0) return "";
	if (prices.length === 1)
		return priceText(prices[0] as string, event.currency);
	const lowest = prices.reduce((a, b) => (BigInt(a) <= BigInt(b) ? a : b));
	return lowest === "0"
		? "From free"
		: `From ${formatMoney(lowest, event.currency)}`;
}

export default async function EventPage({ params, searchParams }: PageProps) {
	const { slug } = await params;
	const query = await searchParams;
	const asked = query.invite;
	const codeAsked = query.code;
	// A ticket's own link (Tickets → Who sees it): that ticket alone.
	const onlyAsked =
		typeof query.ticket === "string" && query.ticket.trim() !== ""
			? query.ticket.trim()
			: null;
	const found = await load(slug);
	if (!found) notFound();
	const { event, preview } = found;
	const now = new Date();
	const url = pageUrl(event.slug);
	const places = preview
		? { total: 0, byTicket: {} as Record<string, number> }
		: await placesTaken(event.id);

	const state = eventState(event, now);
	// Its sub-events, when it is a fest: one cached read of their counts.
	const subPlaces =
		event.subEvents.length > 0 && !preview
			? await subEventPlaces(event.id)
			: {};
	const subRows = event.subEvents.map((sub) => ({
		...subEventRow(sub, subPlaces[sub.id], event.timeZone ?? "UTC", now),
		poster: cardPoster(sub),
	}));
	// A sub-event: a few of the others in its main event, on its day when
	// it has one (or the next ones when none is left that day).
	const main = event.partOf;
	const siblingPlaces = main && !preview ? await subEventPlaces(main.id) : {};
	const more = main
		? moreIn(
				main.events
					.filter((sub) => sub.id !== event.id)
					.map((sub) => ({
						...subEventRow(
							sub,
							siblingPlaces[sub.id],
							main.timeZone ?? "UTC",
							now,
						),
						poster: cardPoster(sub),
					}))
					.filter(
						(row) =>
							row.status.kind !== "ended" && row.status.kind !== "cancelled",
					),
				event.startsAt,
				main.timeZone ?? "UTC",
			)
		: null;
	const mainWhen = main?.startsAt
		? eventWhen(main.startsAt, main.endsAt, main.timeZone, now)
		: null;
	// A fest whose guests register in its events, not on it (its organizer's
	// choice, 20270124090000): the Register card's place sends them to the
	// events. As the database decides it: once a sub-event is public (in a
	// preview, any sub-event, to show how it will look).
	const eventsOnly =
		subRows.length > 0 &&
		(event.tickets.length === 0 ||
			(!event.mainRegistration &&
				(preview ||
					event.subEvents.some(
						(sub) => sub.status === "published" || sub.status === "completed",
					))));
	// The organizer's recap links, shown once the event is over.
	const recap =
		state.kind === "ended"
			? [
					event.recapVideoUrl
						? { label: "Watch the recap", href: event.recapVideoUrl }
						: null,
					event.recapAlbumUrl
						? { label: "See the photos", href: event.recapAlbumUrl }
						: null,
				].filter((link) => link !== null)
			: [];
	const payments = paymentsOn();
	// A share link or access code: which invite-only ticket it opens.
	const invite =
		typeof asked === "string" && asked.trim() && !preview
			? await openInvite(event.id, asked.trim())
			: null;
	// A discount code, typed or from its link: each paid ticket's price with
	// it. Checked as given, not by the cached "has codes", so a code just
	// turned on works at once.
	const codeGiven = typeof codeAsked === "string" && codeAsked.trim() !== "";
	const coupon =
		codeGiven && payments && !preview
			? await openCoupon(event.id, codeAsked)
			: null;
	const when = event.startsAt
		? eventWhen(event.startsAt, event.endsAt, event.timeZone, now)
		: null;
	// Add to calendar, while there is something still to go to.
	const calendarEntry =
		state.kind === "ended" || state.kind === "cancelled"
			? null
			: calendarEventOf(event, url);
	// A release waits for its ticket to sell out or close. The database
	// checks the same when someone registers; this only decides what shows.
	const released = new Set(
		event.tickets
			.filter((t) => releases(t, places.byTicket[t.id] ?? 0, now))
			.map((t) => t.id),
	);
	const allTickets: CardTicket[] = event.tickets.flatMap((t) => {
		// Invite only: shown only to someone whose link or code opens it.
		const invited = invite?.ticketId === t.id;
		if (t.inviteOnly && !invited && !preview) return [];
		if (t.showAfterTicketId && !released.has(t.showAfterTicketId)) return [];
		// An application is paid for once accepted, at the ticket's price:
		// a discount code isn't taken for it.
		const codePrice = t.needsApproval ? undefined : coupon?.prices[t.id];
		const pay = payments ? payOf(t, event.currency, codePrice) : null;
		const ticket = ticketState(
			invited ? { ...t, inviteOnly: false } : t,
			event,
			{ total: places.total, ticket: places.byTicket[t.id] ?? 0 },
			payments,
			now,
		);
		// Outside its own dates, and set to be hidden then: not on the page.
		if (
			t.hideUnavailable &&
			(ticket.kind === "upcoming" || ticket.kind === "ended")
		)
			return [];
		// The price before the offer, crossed out. A discount code shows its
		// own crossed price instead, so the page never shows two.
		const regular =
			t.regularPriceMinor && t.priceMinor !== "0" && codePrice === undefined
				? t.regularPriceMinor
				: null;
		const off = regular
			? percentOff(BigInt(regular), BigInt(t.priceMinor))
			: null;
		const op = SHOW_IF_OPS.find((o) => o === t.showIfOp);
		return [
			{
				id: t.id,
				name: t.name,
				description: t.description,
				// The fee beside the price from the start: never a surprise at Pay.
				price: pay?.feeMinor
					? `${formatRupees(BigInt(pay.priceMinor))} + ${formatRupees(BigInt(pay.feeMinor))} fee`
					: priceText(codePrice ?? t.priceMinor, event.currency),
				was:
					codePrice !== undefined
						? priceText(t.priceMinor, event.currency)
						: regular && off !== null
							? priceText(regular, event.currency)
							: null,
				off: codePrice === undefined ? off : null,
				label: t.label ? { text: t.label, tone: t.labelTone } : null,
				category: t.category,
				showIf:
					op && t.showIfFieldId
						? { op: op as ShowIfOp, values: t.showIfValues }
						: null,
				state: ticket,
				pay,
				approval: t.needsApproval,
				team:
					t.booking === "team" ? { min: t.teamMin, max: t.maxPerPerson } : null,
				availableText:
					ticket.kind === "upcoming"
						? `${shortWhen(ticket.from, event.timeZone)} ${when?.zone ?? ""}`.trim()
						: null,
			},
		];
	});
	// Its own link: that ticket alone, when it is on the page for this guest.
	const only = onlyAsked
		? (allTickets.find((t) => t.id === onlyAsked) ?? null)
		: null;
	const tickets = only ? [only] : allTickets;
	// Nobody can register here now (cancelled, over, closed, paused, or every
	// place taken with no waitlist): one quiet line says so in place of the
	// Register card, as MakeMyPass does. A draft preview keeps the card.
	const closedLine: ClosedReason | null = eventsOnly
		? null
		: state.kind === "cancelled" ||
				state.kind === "ended" ||
				state.kind === "closed" ||
				state.kind === "paused"
			? state.kind
			: state.kind === "open" &&
					tickets.length > 0 &&
					tickets.every(
						(t) =>
							(t.state.kind === "full" && !t.state.waitlist) ||
							t.state.kind === "closed" ||
							t.state.kind === "ended",
					)
				? "sold-out"
				: null;
	// With no Register card, the page runs the full width in one column.
	const wide = eventsOnly || closedLine !== null;
	// Where a guest can reach the organizer: its organization's page.
	const contact = event.hosts.find((h) => h.handle) ?? null;
	// One question decides answer-rule tickets (the database keeps it to one).
	const ticketQuestion =
		event.tickets.find((t) => t.showIfFieldId && t.showIfOp)?.showIfFieldId ??
		null;
	const opens =
		state.kind === "not_open"
			? `${shortWhen(state.opensAt, event.timeZone)} ${when?.zone ?? ""}`.trim()
			: null;
	const poster = posterOf(event);
	const price = priceSummary(event);
	const inPerson = event.format !== "online";
	const hasMap = inPerson && event.venueLat !== null && event.venueLng !== null;
	const hasPlace = inPerson && Boolean(event.venueName || event.venueAddress);
	const mapsHref = hasMap
		? `https://www.google.com/maps/search/?api=1&query=${event.venueLat},${event.venueLng}`
		: hasPlace
			? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
					[event.venueName, event.venueAddress].filter(Boolean).join(", "),
				)}`
			: null;
	const host = event.hosts[0];
	const going = places.total;

	const themeCss = eventThemeCss(event.theme, "[data-event-theme]");

	return (
		<div className={styles.theme} data-event-theme="">
			{themeCss ? (
				// Built in core from checked #rrggbb codes only (eventThemeCss),
				// never from text an organizer typed.
				<style
					// biome-ignore lint/security/noDangerouslySetInnerHtml: computed colours only
					dangerouslySetInnerHTML={{ __html: themeCss }}
				/>
			) : null}
			{themeCss ? <div className={styles.wash} aria-hidden="true" /> : null}
			<div className={backdrop.backdrop} aria-hidden="true" />
			<main className={styles.page} id="main">
				{/* Phones: whose page this is, before the event, as MakeMyPass
				    opens its pages. Wider, the footer carries it. */}
				<div className={styles.bar}>
					<Link href="/" className={styles.footBrand}>
						<Brand />
					</Link>
				</div>
				{preview ? (
					<p className={styles.previewBar}>
						<span>
							<strong>Not published.</strong> Only your team can see this page.
						</span>
						<Link
							href={`/dashboard/${encodeURIComponent(event.slug)}/overview`}
						>
							Back to the dashboard
						</Link>
					</p>
				) : null}

				{event.startsAt && !preview ? (
					<script
						type="application/ld+json"
						// biome-ignore lint/security/noDangerouslySetInnerHtml: JSON with every "<" escaped (eventJsonLd), not markup
						dangerouslySetInnerHTML={{
							__html: eventJsonLd({
								slug: event.slug,
								title: event.title,
								startsAt: event.startsAt,
								endsAt: event.endsAt,
								format: event.format,
								venueName: event.venueName,
								venueAddress: event.venueAddress,
								url,
								image: poster?.large ?? null,
								cancelled: event.status === "cancelled",
								organizer: host?.name ?? null,
								// Only the events a visitor can open, each by its own page.
								subEvents: event.subEvents
									.filter((sub) => sub.startsAt && sub.status !== "cancelled")
									.map((sub) => ({
										title: sub.title,
										url: pageUrl(sub.slug),
										startsAt: sub.startsAt,
									})),
								superEvent: main
									? {
											title: main.title,
											url: pageUrl(main.slug),
											startsAt: main.startsAt,
										}
									: null,
							}),
						}}
					/>
				) : null}

				<div className={styles.layout} data-wide={wide ? "" : undefined}>
					<article
						className={styles.ticket}
						data-poster={poster ? "" : undefined}
						aria-labelledby="event-title"
					>
						{poster ? (
							<>
								<div className={styles.ticketPoster}>
									<Poster
										small={poster.small}
										large={poster.large}
										shape={poster.shape}
										alt={event.posterAlt ?? `Poster for ${event.title}`}
										title={event.title}
									/>
								</div>
								<div className={styles.perf} aria-hidden="true">
									<span className={styles.notch} data-side="start" />
									<span className={styles.notch} data-side="end" />
								</div>
							</>
						) : null}

						<div className={styles.ticketBody}>
							<div className={styles.ticketHead}>
								{main ? (
									<Link
										className={styles.partOf}
										href={`/event/${encodeURIComponent(main.slug)}`}
									>
										<span>
											Part of{" "}
											<span className={styles.partOfName}>{main.title}</span>
										</span>
										{mainWhen ? (
											<span className={styles.partOfWhen}>{mainWhen.day}</span>
										) : null}
									</Link>
								) : null}
								{event.status === "cancelled" ? (
									<p className={styles.cancelled}>Cancelled</p>
								) : state.kind === "ended" ? (
									<p className={styles.endedBadge}>Ended</p>
								) : null}
								<h1 className={styles.title} id="event-title">
									{event.title}
								</h1>
								{host || going > 0 ? (
									<div className={styles.hosted}>
										{host ? (
											<>
												<span>Hosted by</span>
												<HostedBy
													hosts={event.hosts.map((h) => ({
														name: h.name,
														role: h.role,
														handle: h.handle,
														logo: h.logoPath
															? imageUrl(`${h.logoPath}-256.webp`)
															: null,
													}))}
												/>
											</>
										) : null}
										{going > 0 ? (
											<span className={styles.going}>{going} going</span>
										) : null}
									</div>
								) : null}
							</div>

							<div className={styles.cells}>
								{when ? (
									<div className={styles.cell}>
										<span className={styles.cellTile} aria-hidden="true">
											<span className={styles.tileMonth}>{when.month}</span>
											<span className={styles.tileDate}>{when.date}</span>
										</span>
										<div className={styles.cellText}>
											<p className={styles.cellLabel}>{when.day}</p>
											<p className={styles.cellValue}>
												<time dateTime={event.startsAt ?? undefined}>
													{when.time}
												</time>{" "}
												<span className={styles.cellZone}>{when.zone}</span>
											</p>
										</div>
										{calendarEntry ? (
											<span className={styles.cellAction}>
												<AddToCalendar
													google={googleCalendarUrl(calendarEntry)}
													outlook={outlookCalendarUrl(calendarEntry)}
													ics={`/event/${encodeURIComponent(event.slug)}/calendar.ics`}
												/>
											</span>
										) : null}
									</div>
								) : null}
								{hasPlace ? (
									<a className={styles.cell} href="#location">
										<span className={styles.cellTile} aria-hidden="true">
											<PinIcon />
										</span>
										<span className={styles.cellText}>
											<span
												className={styles.cellLabel}
												data-plain={event.format === "hybrid" ? undefined : ""}
											>
												{event.format === "hybrid"
													? "Location · also online"
													: "Location"}
											</span>
											<span className={styles.cellValue}>
												{event.venueName ?? event.venueAddress}
											</span>
										</span>
									</a>
								) : (
									<div className={styles.cell}>
										<span className={styles.cellTile} aria-hidden="true">
											{inPerson ? <PinIcon /> : <GlobeIcon />}
										</span>
										<div className={styles.cellText}>
											<p className={styles.cellLabel}>
												{inPerson ? "Location" : "Online"}
											</p>
											<p className={styles.cellValue}>
												{inPerson
													? "To be announced"
													: "Link sent when you register"}
											</p>
										</div>
									</div>
								)}
							</div>

							{event.links.length > 0 ? (
								<div className={styles.links}>
									<ul className={styles.linkRow} aria-label="Links">
										{event.links.map((link) => (
											<li key={link.url}>
												<a
													className={styles.iconLink}
													href={link.url}
													target={
														link.url.startsWith("https:") ? "_blank" : undefined
													}
													rel="noopener noreferrer nofollow ugc"
													title={PLATFORMS[link.kind].label}
												>
													<LinkKindIcon kind={link.kind} />
													<span className={styles.srOnly}>
														{PLATFORMS[link.kind].label}
													</span>
												</a>
											</li>
										))}
									</ul>
								</div>
							) : null}

							{eventsOnly ? (
								<EventsIntro
									count={subRows.length}
									days={dayCount(subRows, event.timeZone ?? "UTC")}
									from={lowestPrice(subRows)}
									ended={state.kind === "ended"}
								/>
							) : null}

							{/* Post Event → Photos and recap: once it has ended. */}
							{recap.length > 0 ? (
								<section className={styles.recap} aria-labelledby="recap-label">
									<h2 className={styles.label} id="recap-label">
										Photos and recap
									</h2>
									<div className={styles.recapLinks}>
										{recap.map((link) => (
											<a
												key={link.label}
												className={styles.secondary}
												href={link.href}
												target="_blank"
												rel="noopener noreferrer nofollow"
											>
												{link.label} <span aria-hidden="true">↗</span>
												<span className={styles.srOnly}>
													{" "}
													(opens in a new tab)
												</span>
											</a>
										))}
									</div>
								</section>
							) : null}
						</div>
					</article>

					{wide ? null : (
						<div className={styles.registerSlot} id="register">
							{wide ? null : (
								<RegistrationCard
									eventId={event.id}
									eventTitle={event.title}
									eventState={state}
									opensText={opens}
									tickets={tickets}
									form={event.form}
									siteKey={turnstileSiteKey()}
									price={price}
									ticketsFirst={event.ticketsFirst}
									invite={
										invite
											? {
													secret: invite.secret,
													email: invite.email,
													ticketId: invite.ticketId,
												}
											: null
									}
									inviteAsked={
										typeof asked === "string" && asked.trim() !== "" && !invite
									}
									codeWelcome={event.tickets.some((t) => t.inviteOnly)}
									coupon={coupon ? { code: coupon.code } : null}
									couponAsked={codeGiven && !coupon && !preview}
									couponsOn={payments && event.hasCoupons && !preview}
									ticketQuestion={ticketQuestion}
									only={only ? only.id : null}
									onlyAsked={onlyAsked !== null && only === null}
								/>
							)}
						</div>
					)}

					<div className={styles.rest}>
						{closedLine ? (
							<ClosedLine
								reason={closedLine}
								contact={
									contact?.handle
										? { name: contact.name, href: `/${contact.handle}` }
										: null
								}
							/>
						) : null}

						{/* Nothing written, nothing shown: an empty card says nothing. */}
						{event.about ? (
							<section className={styles.card} aria-labelledby="about-label">
								<h2 className={styles.label} id="about-label">
									About event
								</h2>
								{eventsOnly && aboutIsLong(event.about) ? (
									<AboutFold>
										<div className={styles.prose}>
											<AboutView
												doc={event.about}
												imagePrefix={imageUrl(`events/${event.id}/`)}
											/>
										</div>
									</AboutFold>
								) : (
									<div className={styles.prose}>
										<AboutView
											doc={event.about}
											imagePrefix={imageUrl(`events/${event.id}/`)}
										/>
									</div>
								)}
							</section>
						) : null}

						{subRows.length > 0 ? (
							<Programme
								className={styles.card}
								title={event.title}
								timeZone={event.timeZone ?? "UTC"}
								rows={subRows}
							/>
						) : null}

						{hasPlace ? (
							<section
								className={styles.card}
								id="location"
								aria-labelledby="location-label"
							>
								<div className={styles.locationHead}>
									<h2 className={styles.label} id="location-label">
										Location
									</h2>
									{mapsHref ? (
										<a
											className={styles.mapsLink}
											href={mapsHref}
											target="_blank"
											rel="noopener noreferrer"
										>
											Open in Maps <span aria-hidden="true">↗</span>
											<span className={styles.srOnly}>
												{" "}
												(opens in a new tab)
											</span>
										</a>
									) : null}
								</div>
								{/* The ticket’s Location row already names the venue and
							    shows the address cut short: here, the map, then the
							    whole address once. */}
								{hasMap ? (
									<LocationMap
										lat={event.venueLat as number}
										lng={event.venueLng as number}
										label={event.venueName ?? "the venue"}
									/>
								) : null}
								<p className={styles.placeAddress}>
									{event.venueAddress ?? event.venueName}
								</p>
							</section>
						) : null}

						{main && more && more.rows.length > 0 ? (
							<MoreIn
								className={styles.card}
								title={main.title}
								mainSlug={main.slug}
								total={main.events.length}
								day={more.day}
								rows={more.rows}
							/>
						) : null}

						{event.sponsorTiers.length > 0 ? (
							<Sponsors
								className={`${styles.card}`}
								tiers={event.sponsorTiers}
							/>
						) : null}
					</div>
				</div>

				{!eventsOnly &&
				state.kind === "open" &&
				tickets.some((t) => t.state.kind === "available") ? (
					<RegisterJump targetId="register" />
				) : null}

				<footer className={styles.foot}>
					<Link href="/" className={styles.footBrand}>
						<Brand />
					</Link>
					<nav aria-label="Legal" className={styles.footLinks}>
						<Link href="/terms-of-service">Terms</Link>
						<Link href="/privacy-policy">Privacy</Link>
						<Link href="/refund-policy">Refunds</Link>
					</nav>
				</footer>
			</main>
		</div>
	);
}

/**
 * On a main event whose guests register in its events: how many there are,
 * and the way down to them, in the top card where the Register card was.
 */
function EventsIntro({
	count,
	days,
	from,
	ended,
}: {
	count: number;
	days: number;
	from: string | null;
	ended: boolean;
}) {
	return (
		<div className={styles.eventsIntro}>
			<p className={styles.eventsSummary}>
				<span>
					<strong>{count}</strong> {count === 1 ? "event" : "events"}
				</span>
				{days > 1 ? (
					<span>
						<strong>{days}</strong> days
					</span>
				) : null}
				{from ? (
					<span>
						From <strong>{from}</strong>
					</span>
				) : null}
			</p>
			<a className={styles.primary} href="#events">
				{ended ? "See the events" : "Choose an event"}
				<span aria-hidden="true"> ↓</span>
			</a>
		</div>
	);
}

type ClosedReason = "cancelled" | "ended" | "closed" | "paused" | "sold-out";

const CLOSED_WORDS: Record<ClosedReason, { lead: string; note: string }> = {
	cancelled: {
		lead: "This event was cancelled.",
		note: "Registered guests were emailed. For refunds or questions, contact the organizer.",
	},
	ended: {
		lead: "Registration is closed.",
		note: "This event has ended.",
	},
	closed: {
		lead: "Registration is closed.",
		note: "The organizer has closed registration.",
	},
	paused: {
		lead: "Registration is paused.",
		note: "The organizer has paused registration for now. Check back soon.",
	},
	"sold-out": {
		lead: "Registration is closed.",
		note: "Every place has been taken.",
	},
};

/** In place of the Register card when nobody can register: why, and who to ask. */
function ClosedLine({
	reason,
	contact,
}: {
	reason: ClosedReason;
	contact: { name: string; href: string } | null;
}) {
	const words = CLOSED_WORDS[reason];
	return (
		<div className={styles.closedLine} id="register">
			<div>
				<p className={styles.closedLead}>{words.lead}</p>
				<p className={styles.closedNote}>{words.note}</p>
			</div>
			{contact ? (
				<Link className={styles.secondary} href={contact.href}>
					Contact {contact.name}
				</Link>
			) : null}
		</div>
	);
}

/** The cheapest price among the events, as their rows say it ("Free" wins). */
function lowestPrice(rows: readonly { price: string | null }[]): string | null {
	const prices = rows.flatMap((row) => (row.price ? [row.price] : []));
	if (prices.length === 0) return null;
	if (prices.some((p) => p === "Free" || p.endsWith("Free"))) return "Free";
	const valued = prices
		.map((p) => ({
			p: p.replace(/^From\s+/, ""),
			n: Number(p.replace(/[^0-9.]/g, "")),
		}))
		.filter((v) => Number.isFinite(v.n) && v.n > 0)
		.sort((x, y) => x.n - y.n);
	return valued[0]?.p ?? null;
}

/**
 * Whether an About is long enough to fold: about a dozen lines of text, or
 * an image. Measured on the server, so the fold is there from the start.
 */
function aboutIsLong(doc: AboutNode): boolean {
	let weight = 0;
	const walk = (node: AboutNode): void => {
		if (node.type === "text") weight += node.text.length;
		else if (node.type === "image") weight += 600;
		else if (node.type !== "hardBreak" && node.type !== "doc") weight += 60;
		if ("content" in node && node.content) node.content.forEach(walk);
	};
	walk(doc);
	return weight > 700;
}

/** How many days the events fall on, in the main event's zone. */
function dayCount(
	rows: readonly { startsAt: string | null }[],
	timeZone: string,
): number {
	const keyOf = new Intl.DateTimeFormat("en-CA", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	});
	return new Set(
		rows.flatMap((row) =>
			row.startsAt ? [keyOf.format(new Date(row.startsAt))] : [],
		),
	).size;
}

/**
 * Up to three of the other events beside a sub-event: those on its day (in
 * the main event's zone), else the next ones, else the first ones listed.
 */
function moreIn(
	rows: ReturnType<typeof subEventRow>[],
	startsAt: string | null,
	timeZone: string,
): { day: string | null; rows: ReturnType<typeof subEventRow>[] } {
	const keyOf = new Intl.DateTimeFormat("en-CA", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	});
	if (startsAt) {
		const key = keyOf.format(new Date(startsAt));
		const sameDay = rows.filter(
			(row) => row.startsAt && keyOf.format(new Date(row.startsAt)) === key,
		);
		if (sameDay.length > 0)
			return {
				day: new Intl.DateTimeFormat("en-IN", {
					timeZone,
					weekday: "long",
				}).format(new Date(startsAt)),
				rows: sameDay.slice(0, 3),
			};
		const later = rows.filter((row) => row.startsAt && row.startsAt > startsAt);
		if (later.length > 0) return { day: null, rows: later.slice(0, 3) };
	}
	return { day: null, rows: rows.slice(0, 3) };
}
