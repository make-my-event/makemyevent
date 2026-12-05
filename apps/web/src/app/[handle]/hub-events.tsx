import {
	type DirectoryEvent,
	type DirectoryTicket,
	directoryTickets,
	organizationEvents,
	PAST_DAYS,
} from "@/lib/event-directory";
import directory from "@/app/events/directory.module.css";
import { EventCard } from "@/app/events/event-card";
import styles from "./hub.module.css";

/**
 * The organization's events on its page, as the /events directory shows
 * them: the same cards, by the same rules (listed and published only).
 * Upcoming always has a heading, saying so when there are none; Past (the
 * last PAST_DAYS) appears only when something ended in that time.
 */
export async function HubEvents({
	organizationId,
	name,
}: {
	organizationId: string;
	name: string;
}) {
	let upcoming: DirectoryEvent[];
	let past: DirectoryEvent[];
	let tickets: DirectoryTicket[];
	try {
		const [ahead, behind] = await Promise.all([
			organizationEvents(organizationId, "upcoming"),
			organizationEvents(organizationId, "past"),
		]);
		upcoming = ahead.events;
		past = behind.events;
		tickets = await directoryTickets([...upcoming, ...past].map((e) => e.id));
	} catch (error) {
		console.error(
			JSON.stringify({
				event: "hub.events_read_failed",
				organization: organizationId,
				message: error instanceof Error ? error.message : String(error),
			}),
		);
		return (
			<section className={styles.section} aria-labelledby="hub-upcoming">
				<h2 className={styles.heading} id="hub-upcoming">
					Upcoming events
				</h2>
				<p className={`${styles.card} ${styles.empty}`}>
					Events didn't load just now. Reload the page to try again.
				</p>
			</section>
		);
	}

	const now = new Date();
	return (
		<>
			<section className={styles.section} aria-labelledby="hub-upcoming">
				<div className={styles.sectionHead}>
					<h2 className={styles.heading} id="hub-upcoming">
						Upcoming events
					</h2>
					{upcoming.length > 0 ? (
						<p className={directory.count}>{countText(upcoming.length)}</p>
					) : null}
				</div>
				{upcoming.length > 0 ? (
					<Cards events={upcoming} tickets={tickets} now={now} />
				) : (
					<p className={`${styles.card} ${styles.empty}`}>
						{name} has no upcoming events yet.
					</p>
				)}
			</section>

			{past.length > 0 ? (
				<section className={styles.section} aria-labelledby="hub-past">
					<div className={styles.sectionHead}>
						<h2 className={styles.heading} id="hub-past">
							Past events
						</h2>
						<p className={directory.count}>{`In the last ${PAST_DAYS} days`}</p>
					</div>
					<Cards events={past} tickets={tickets} now={now} />
				</section>
			) : null}
		</>
	);
}

function countText(count: number): string {
	return count === 1 ? "1 event" : `${count} events`;
}

function Cards({
	events,
	tickets,
	now,
}: {
	events: DirectoryEvent[];
	tickets: DirectoryTicket[];
	now: Date;
}) {
	return (
		<ul className={directory.grid}>
			{events.map((event, index) => (
				<li key={event.id} className={directory.item}>
					<EventCard
						event={event}
						tickets={tickets.filter((ticket) => ticket.eventId === event.id)}
						view="grid"
						now={now}
						eager={index < 4}
						heading={3}
					/>
				</li>
			))}
		</ul>
	);
}
