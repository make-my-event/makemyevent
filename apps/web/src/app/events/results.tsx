import {
	DIRECTORY_DEFAULTS,
	DIRECTORY_PAGE_SIZE,
	type DirectoryFilters,
	directoryQuery,
	isFiltered,
} from "@makemyevent/core";
import Link from "next/link";
import {
	type DirectoryEvent,
	type DirectoryPage,
	type DirectoryTicket,
	directoryPage,
	PAST_DAYS,
	directoryTickets,
} from "@/lib/event-directory";
import styles from "./directory.module.css";
import { DAY_GROUP_LABELS, groupByDay } from "./day-groups";
import { EventCard } from "./event-card";

/**
 * A page of results: the count, the cards (grid or compact list), and the
 * page links. Every state is drawn here: the list, nothing listed yet,
 * nothing matching, a page past the end, and a failed read.
 */
export async function Results({ filters }: { filters: DirectoryFilters }) {
	let page: DirectoryPage;
	let tickets: DirectoryTicket[];
	try {
		page = await directoryPage(filters);
		tickets = await directoryTickets(page.events.map((e) => e.id));
	} catch (error) {
		console.error(
			JSON.stringify({
				event: "directory.read_failed",
				message: error instanceof Error ? error.message : String(error),
			}),
		);
		return (
			<Empty
				title="Events didn’t load."
				text="The list couldn’t be read just now. Your filters are kept."
				action={{
					label: "Try again",
					href: `/events${directoryQuery(filters)}`,
				}}
			/>
		);
	}

	const now = new Date();
	const past = filters.time === "past";

	if (page.events.length === 0) {
		if (filters.page > 1)
			return (
				<Empty
					title="This page is past the end of the list."
					text="The list is shorter than it was when this link was made."
					action={{
						label: "Go to the first page",
						href: `/events${directoryQuery({ ...filters, page: 1 })}`,
					}}
				/>
			);
		if (isFiltered(filters))
			return (
				<Empty
					title="No events match these filters."
					text={
						filters.q
							? `Nothing matches “${filters.q}” with the filters chosen. Try fewer filters or other words.`
							: "Try fewer filters, or another date range."
					}
					action={{
						label: "Clear filters",
						href: `/events${directoryQuery({ ...DIRECTORY_DEFAULTS, time: filters.time, view: filters.view })}`,
					}}
				/>
			);
		return past ? (
			<Empty
				title="No events finished this past week."
				text={`Events show here for ${PAST_DAYS} days after they finish.`}
				action={{
					label: "See upcoming events",
					href: `/events${directoryQuery({ ...DIRECTORY_DEFAULTS, view: filters.view })}`,
				}}
			/>
		) : (
			<Empty
				title="No upcoming events yet."
				text="Events show here once their organizers list them. Hosting one? Create it and turn on listing when you publish."
				action={{ label: "Create an event", href: "/events/new" }}
				secondary={{
					label: "See past events",
					href: `/events${directoryQuery({ ...DIRECTORY_DEFAULTS, time: "past", view: filters.view })}`,
				}}
			/>
		);
	}

	const byEvent = new Map<string, DirectoryTicket[]>();
	for (const ticket of tickets) {
		const list = byEvent.get(ticket.eventId) ?? [];
		list.push(ticket);
		byEvent.set(ticket.eventId, list);
	}

	// Soonest first, the upcoming list reads as days: Today, This week,
	// This month, then the rest. Any other order would scatter the headings.
	const grouped = !past && filters.sort === "soonest";
	let shown = 0;
	const cards = (
		events: DirectoryEvent[],
		heading: 2 | 3,
		lead: boolean,
		label?: string,
	) => (
		<ul
			className={filters.view === "compact" ? styles.list : styles.grid}
			aria-label={label}
		>
			{events.map((event) => {
				// The first row is in view on load: its posters are fetched
				// first, the rest as they scroll near.
				const eager = lead && shown++ < 4;
				return (
					<li key={event.id} className={styles.item}>
						<EventCard
							event={event}
							tickets={byEvent.get(event.id) ?? []}
							view={filters.view}
							now={now}
							eager={eager}
							heading={heading}
						/>
					</li>
				);
			})}
		</ul>
	);

	const first = (filters.page - 1) * DIRECTORY_PAGE_SIZE + 1;
	const last = first + page.events.length - 1;
	const noun = past ? "past" : "upcoming";
	const count =
		page.total <= DIRECTORY_PAGE_SIZE
			? `${page.total} ${noun} ${page.total === 1 ? "event" : "events"}`
			: `${first}–${last} of ${page.total} ${noun} events`;

	return (
		<>
			<p className={styles.count} role="status">
				{count}
			</p>
			{grouped
				? groupByDay(page.events, now).map((run, g) => {
						const id = `day-${run.group}`;
						return (
							<section
								key={run.group}
								className={styles.dayGroup}
								aria-labelledby={id}
							>
								<h2 className={styles.dayTitle} id={id}>
									{DAY_GROUP_LABELS[run.group]}
								</h2>
								{cards(run.events, 3, g === 0)}
							</section>
						);
					})
				: cards(page.events, 2, true, `${past ? "Past" : "Upcoming"} events`)}
			<Pages filters={filters} total={page.total} />
		</>
	);
}

function Empty({
	title,
	text,
	action,
	secondary,
}: {
	title: string;
	text: string;
	action: { label: string; href: string };
	secondary?: { label: string; href: string };
}) {
	return (
		<section className={styles.empty} aria-labelledby="directory-empty">
			<h2 className={styles.emptyTitle} id="directory-empty">
				{title}
			</h2>
			<p className={styles.emptyText}>{text}</p>
			<div className={styles.emptyActions}>
				<Link className={styles.primary} href={action.href}>
					{action.label}
				</Link>
				{secondary ? (
					<Link className={styles.secondary} href={secondary.href}>
						{secondary.label}
					</Link>
				) : null}
			</div>
		</section>
	);
}

/** Page numbers around the current one, with the first and last always shown. */
function pageNumbers(current: number, count: number): (number | "gap")[] {
	const wanted = new Set([1, count, current - 1, current, current + 1]);
	const list = [...wanted]
		.filter((n) => n >= 1 && n <= count)
		.sort((a, b) => a - b);
	const out: (number | "gap")[] = [];
	for (const [i, n] of list.entries()) {
		const before = list[i - 1];
		if (before !== undefined && n - before > 1) out.push("gap");
		out.push(n);
	}
	return out;
}

function Pages({
	filters,
	total,
}: {
	filters: DirectoryFilters;
	total: number;
}) {
	const count = Math.ceil(total / DIRECTORY_PAGE_SIZE);
	if (count <= 1) return null;
	const href = (page: number) =>
		`/events${directoryQuery({ ...filters, page })}`;
	const current = Math.min(filters.page, count);
	return (
		<nav className={styles.pages} aria-label="Pages">
			{current > 1 ? (
				<Link className={styles.pageStep} href={href(current - 1)}>
					Previous
				</Link>
			) : (
				<span className={styles.pageStep} aria-disabled="true">
					Previous
				</span>
			)}
			<ol className={styles.pageList}>
				{pageNumbers(current, count).map((n, i) =>
					n === "gap" ? (
						// biome-ignore lint/suspicious/noArrayIndexKey: gaps have no identity of their own
						<li key={`gap${i}`} className={styles.pageGap} aria-hidden="true">
							…
						</li>
					) : (
						<li key={n}>
							<Link
								className={styles.pageLink}
								href={href(n)}
								aria-current={n === current ? "page" : undefined}
								aria-label={`Page ${n}`}
							>
								{n}
							</Link>
						</li>
					),
				)}
			</ol>
			{current < count ? (
				<Link className={styles.pageStep} href={href(current + 1)}>
					Next
				</Link>
			) : (
				<span className={styles.pageStep} aria-disabled="true">
					Next
				</span>
			)}
		</nav>
	);
}

/** Stand-ins the size of the cards, so nothing moves when they arrive. */
export function ResultsSkeleton({ view }: { view: DirectoryFilters["view"] }) {
	const bones = Array.from({ length: 8 }, (_, i) => i);
	return (
		<div aria-busy="true">
			<span className={styles.srOnly} role="status">
				Loading events
			</span>
			<span className={`${styles.bone} ${styles.countBone}`} />
			<ul
				className={view === "compact" ? styles.list : styles.grid}
				aria-hidden="true"
			>
				{bones.map((i) => (
					<li key={i} className={styles.item}>
						<div className={styles.card} data-view={view}>
							<span className={styles.media}>
								<span className={`${styles.bone} ${styles.posterBone}`} />
							</span>
							<div className={styles.body}>
								<span className={`${styles.bone} ${styles.titleBone}`} />
								<span className={`${styles.bone} ${styles.hostBone}`} />
								<span className={`${styles.bone} ${styles.factBone}`} />
								<span className={`${styles.bone} ${styles.factBone}`} />
							</div>
							{view === "compact" ? (
								<div className={styles.foot}>
									<span className={`${styles.bone} ${styles.priceBone}`} />
									<span className={`${styles.bone} ${styles.chipBone}`} />
								</div>
							) : null}
						</div>
					</li>
				))}
			</ul>
		</div>
	);
}
