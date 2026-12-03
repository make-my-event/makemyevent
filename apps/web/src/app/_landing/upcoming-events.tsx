import { DIRECTORY_DEFAULTS } from "@makemyevent/core";
import Link from "next/link";
import { EventCard } from "@/app/events/event-card";
import {
	type DirectoryEvent,
	type DirectoryTicket,
	directoryPage,
	directoryTickets,
} from "@/lib/event-directory";
import styles from "../landing.module.css";

/** One row's worth at the widest; narrower screens show fewer (the CSS). */
const SHOWN = 5;

/**
 * The next few listed events, in the same cards as /events, and the way to
 * the rest of them. For whoever lands here looking for something to go to
 * rather than something to host.
 *
 * It reads the directory's first page, the same cached answer /events
 * serves by default, so the home page adds no query of its own. With
 * nothing upcoming, or if the read fails, the section isn't drawn at all:
 * an empty shelf on the front page helps no one.
 */
export async function UpcomingEvents() {
	let events: DirectoryEvent[];
	let total: number;
	let tickets: DirectoryTicket[];
	try {
		const page = await directoryPage(DIRECTORY_DEFAULTS);
		events = page.events.slice(0, SHOWN);
		total = page.total;
		tickets = await directoryTickets(events.map((e) => e.id));
	} catch (error) {
		console.error(
			JSON.stringify({
				event: "landing.upcoming_failed",
				message: error instanceof Error ? error.message : String(error),
			}),
		);
		return null;
	}
	if (events.length === 0) return null;

	const now = new Date();
	return (
		<section className={styles.section} aria-labelledby="upcoming-events">
			<div className={styles.inner}>
				<div className={styles.eventsBox}>
					<div className={styles.eventsHead}>
						<div>
							<h2 className={styles.h2} id="upcoming-events">
								Upcoming events
							</h2>
							<p className={styles.lede}>
								{total === 1
									? "1 event coming up on MakeMyEvent."
									: `${total} events coming up on MakeMyEvent.`}{" "}
								Register in a minute.
							</p>
						</div>
						<Link
							className={`${styles.btn} ${styles.btnSecondary}`}
							href="/events"
						>
							View all events
						</Link>
					</div>
					<ul className={styles.eventsRow}>
						{events.map((event) => (
							<li key={event.id}>
								<EventCard
									event={event}
									tickets={tickets.filter((t) => t.eventId === event.id)}
									view="grid"
									now={now}
									eager={false}
									heading={3}
								/>
							</li>
						))}
					</ul>
				</div>
			</div>
		</section>
	);
}
