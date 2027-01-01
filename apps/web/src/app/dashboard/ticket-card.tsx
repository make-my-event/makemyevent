import Link from "next/link";
import {
	AwardIcon,
	CalendarIcon,
	ChatIcon,
	QrIcon,
	RightIcon,
} from "@/components/icons";
import { cardWhen } from "@/lib/event-text";
import { POSTER_SIZES, posterShape } from "@/lib/poster-shape";
import { imageUrl } from "@/lib/storage";
import styles from "./events.module.css";
import type { MyCertificate } from "./my-certificates";
import type { MyFeedback } from "./my-feedback";
import type { MyTicket } from "./my-tickets";
import { initialsOf } from "./organized-events";
import { ticketState } from "./ticket-state";

/**
 * One ticket on the Attending list: the Organized card's frame, so the two
 * lists read as one, with the ticket and its code where the host's numbers
 * are. The whole card opens the pass; a certificate the event sent them
 * opens from its own link in the footer, above that.
 */
export function TicketCard({
	ticket,
	now,
	certificates = [],
	feedback = null,
}: {
	ticket: MyTicket;
	now: Date;
	certificates?: MyCertificate[];
	/** Their thank-you asked for a rating, still open. */
	feedback?: MyFeedback | null;
}) {
	const state = ticketState(ticket, now);
	const startsAt = ticket.startsAt?.toISOString() ?? null;
	const place =
		ticket.format === "online"
			? "Online"
			: (ticket.venueName ?? ticket.venueAddress ?? "Venue not set");

	return (
		<article className={styles.card}>
			<div className={styles.cover}>
				{ticket.posterPath ? (
					// biome-ignore lint/performance/noImgElement: user-uploaded artwork from storage, not a build-time asset
					<img
						className={styles.coverImage}
						src={imageUrl(`${ticket.posterPath}-540.webp`)}
						alt=""
						width={POSTER_SIZES[posterShape(ticket.posterPath)].small[0]}
						height={POSTER_SIZES[posterShape(ticket.posterPath)].small[1]}
						loading="lazy"
						decoding="async"
					/>
				) : (
					<div className={styles.coverPlaceholder} aria-hidden="true">
						<span className={styles.coverInitials}>
							{initialsOf(ticket.eventTitle)}
						</span>
					</div>
				)}
			</div>

			<div className={styles.info}>
				<div className={styles.details}>
					<div className={styles.heading}>
						<h2 className={styles.title}>
							{ticket.eventTitle}
							{/* One line, like every card: the main event after it. */}
							{ticket.partOf ? (
								<span className={styles.partOf}>
									<span className={styles.srOnly}>, part of </span>
									<span aria-hidden="true"> · </span>
									{ticket.partOf}
								</span>
							) : null}
						</h2>
					</div>

					<p className={styles.place}>
						{state.label ? (
							<span className={styles.code}>{state.label}</span>
						) : null}
						<span className={styles.venue}>{place}</span>
					</p>

					<p className={`${styles.meta} ${styles.dateLine}`}>
						<CalendarIcon className={styles.metaIcon} />
						{startsAt ? (
							<time className={styles.when} dateTime={startsAt}>
								{cardWhen(startsAt, ticket.timeZone)}
							</time>
						) : (
							<span className={styles.when}>
								{cardWhen(null, ticket.timeZone)}
							</span>
						)}
					</p>

					<p className={`${styles.meta} ${styles.metaStrong}`}>
						<QrIcon className={styles.metaIcon} />
						<span className={styles.count}>
							{ticket.ticketName} · {ticket.ticketCode}
						</span>
					</p>
				</div>

				<div className={styles.manageArea}>
					<div className={styles.tear} />
					<div className={styles.footer}>
						<Link
							className={styles.manage}
							href={`/dashboard/attending/${ticket.id}`}
							title={ticket.eventTitle}
						>
							{state.hasPass ? "Pass" : "Details"}
							<span className={styles.srOnly}> for {ticket.eventTitle}</span>
							<RightIcon className={styles.manageIcon} />
						</Link>
						{feedback ? (
							<a
								className={styles.certificate}
								href={feedback.href}
								title={`Rate ${ticket.eventTitle}`}
							>
								<ChatIcon className={styles.manageIcon} />
								{feedback.rated ? "Your rating" : "Rate this event"}
								<span className={styles.srOnly}>, {ticket.eventTitle}</span>
							</a>
						) : null}
						{certificates.length > 0 ? (
							<span className={styles.certificates}>
								{certificates.map((c) => (
									<a
										key={c.href}
										className={styles.certificate}
										href={c.href}
										title={`${c.name} certificate, ${ticket.eventTitle}`}
									>
										<AwardIcon className={styles.manageIcon} />
										{certificates.length === 1 ? "Certificate" : c.name}
										<span className={styles.srOnly}>
											{certificates.length === 1
												? `: ${c.name}, ${ticket.eventTitle}`
												: ` certificate, ${ticket.eventTitle}`}
										</span>
									</a>
								))}
							</span>
						) : null}
					</div>
				</div>
			</div>
		</article>
	);
}
