import Link from "next/link";
import type { Tone } from "./glance-data";
import styles from "./recent-registrations.module.css";
import { RecentTable } from "./recent-table";

/** How many the Overview lists; the Guests section has the rest. */
export const RECENT_LIMIT = 10;

export type RecentRegistration = {
	id: string;
	name: string;
	email: string;
	ticketName: string;
	/** The ticket's colour in the Glance bar, so the two read together. */
	tone: Tone;
	at: Date;
};

const count = new Intl.NumberFormat("en-US");

/**
 * The newest registrations, newest first: who, how to reach them, on which
 * ticket, and when. A real table, so a screen reader reads each cell with
 * its column. On phones the email column gives way and the email sits under
 * the name, so it stays a table there too.
 */
export function RecentRegistrationsCard({
	rows,
	total,
	guestsHref,
	timeZone,
	now,
}: {
	rows: RecentRegistration[];
	total: number;
	guestsHref: string;
	timeZone: string | null;
	now: Date;
}) {
	return (
		<section className={styles.card} aria-labelledby="recent-title">
			<header className={styles.header}>
				<h3 className={styles.title} id="recent-title">
					Recent registrations
				</h3>
				{rows.length > 0 ? (
					<Link className={styles.viewAll} href={guestsHref}>
						View all
					</Link>
				) : null}
			</header>

			{rows.length === 0 ? (
				<div className={styles.empty}>
					<p className={styles.emptyTitle}>No registrations yet</p>
					<p className={styles.emptyText}>
						The newest ones appear here as people register.
					</p>
				</div>
			) : (
				<>
					<RecentTable
						rows={rows}
						guestsHref={guestsHref}
						timeZone={timeZone}
						now={now}
					/>
					<p className={styles.footer}>
						Showing {count.format(rows.length)} of {count.format(total)}{" "}
						{total === 1 ? "registration" : "registrations"}
					</p>
				</>
			)}
		</section>
	);
}

/** The card while it loads: its header and five rows. */
export function RecentRegistrationsSkeleton() {
	return (
		<div className={styles.card} aria-hidden="true">
			<div className={styles.header}>
				<span className={`${styles.bone} ${styles.boneTitle}`} />
			</div>
			<div className={styles.boneRows}>
				{[0, 1, 2, 3, 4].map((n) => (
					<div key={n} className={styles.boneRow}>
						<span className={`${styles.bone} ${styles.boneAvatar}`} />
						<span className={`${styles.bone} ${styles.boneLine}`} />
					</div>
				))}
			</div>
		</div>
	);
}
