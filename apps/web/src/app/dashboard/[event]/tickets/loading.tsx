import styles from "./tickets.module.css";

/** The section's shape while it loads: the strip, then the list of rows. */
export default function TicketsLoading() {
	return (
		<main aria-busy="true">
			<span className={styles.srOnly}>Loading tickets</span>
			<div className={styles.page} aria-hidden="true">
				<span className={`${styles.bone} ${styles.boneStrip}`} />
				<span className={`${styles.bone} ${styles.boneList}`} />
			</div>
		</main>
	);
}
