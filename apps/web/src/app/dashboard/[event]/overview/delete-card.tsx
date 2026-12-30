import Link from "next/link";
import { DeleteEventButton } from "../../delete-event-button";
import { RemoveEventButton } from "../../remove-event-button";
import styles from "./delete-card.module.css";

/**
 * The last card on Overview, for the owner only: deleting the event from
 * inside it, so nobody has to go back to the events list to find the bin.
 * The same rules as there, which the database holds too:
 *
 * - a draft is deleted outright;
 * - an event that is over (completed, cancelled or past its end) is
 *   removed, keeping its paid orders, behind a count of what goes;
 * - a published event still ahead says how: back to Draft from the status
 *   menu while nobody has registered, or cancel it.
 */
export function DeleteCard({
	eventId,
	slug,
	title,
	guests,
	state,
}: {
	eventId: string;
	slug: string;
	title: string;
	guests: number;
	state: "draft" | "over" | "live";
}) {
	return (
		<section className={styles.card} aria-labelledby="delete-event-title">
			<h3 className={styles.title} id="delete-event-title">
				Delete this event
			</h3>
			{state === "draft" ? (
				<>
					<p className={styles.text}>
						Deletes the event with its tickets, invites, team and any guests you
						added, for good.
					</p>
					<DeleteEventButton
						eventId={eventId}
						title={title}
						guests={guests}
						labelled
					/>
				</>
			) : state === "over" ? (
				<>
					<p className={styles.text}>
						Removes its page and guest list for everyone. Paid orders stay, as
						the law requires, but nobody can see them in the app.
					</p>
					<RemoveEventButton eventId={eventId} title={title} labelled />
				</>
			) : (
				<p className={styles.text}>
					It’s published, so it can’t be deleted as it is. If nobody has
					registered, set it back to Draft in the status menu at the top, then
					delete it here. Otherwise, cancel it from the same menu: guests are
					told by email.{" "}
					<Link
						className={styles.link}
						href={`/dashboard/${encodeURIComponent(slug)}/guests`}
					>
						See who registered
					</Link>
				</p>
			)}
		</section>
	);
}
