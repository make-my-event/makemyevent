import page from "../edit/event-page.module.css";
import team from "../overview/team-card.module.css";
import styles from "./sub-events.module.css";

/**
 * The Sub-events card while it loads, built from the card's own classes so
 * it lands without a jump: the title and its two buttons, the totals line,
 * the "Registration on … too" switch, then a day of three rows (time, name
 * and room, status, guests).
 */
export default function SubEventsLoading() {
	return (
		<main aria-busy="true">
			<p className={team.srOnly} role="status">
				Loading sub-events
			</p>
			<section className={team.card} aria-hidden="true">
				<header className={team.header}>
					<div className={team.heading}>
						<span className={`${team.bone} ${team.boneTitle}`} />
					</div>
					<div className={team.tools}>
						<span className={`${team.bone} ${styles.boneButton}`} />
						<span className={`${team.bone} ${styles.boneButton}`} />
					</div>
				</header>
				<p className={styles.totals}>
					<span className={`${team.bone} ${styles.boneTotals}`} />
				</p>
				<div className={styles.mainRegistration}>
					<div className={page.row}>
						<div className={page.rowText}>
							<span className={`${team.bone} ${styles.boneLabel}`} />
							<span className={`${team.bone} ${styles.boneDescription}`} />
						</div>
						<span className={`${team.bone} ${styles.boneSwitch}`} />
					</div>
				</div>
				<div className={styles.day}>
					<p className={styles.dayTitle}>
						<span className={`${team.bone} ${styles.boneDay}`} />
					</p>
					<ul className={styles.rows}>
						{[0, 1, 2].map((row) => (
							<li key={row} className={styles.row}>
								<span className={`${team.bone} ${styles.boneTime}`} />
								<span className={styles.what}>
									<span className={`${team.bone} ${styles.boneName}`} />
									<span className={`${team.bone} ${styles.boneCaption}`} />
								</span>
								<span className={`${team.bone} ${styles.boneStatus}`} />
								<span className={styles.count}>
									<span className={`${team.bone} ${styles.boneStatus}`} />
								</span>
								<span />
							</li>
						))}
					</ul>
				</div>
			</section>
		</main>
	);
}
