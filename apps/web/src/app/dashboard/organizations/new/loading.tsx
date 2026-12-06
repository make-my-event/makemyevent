import styles from "./org.module.css";

/** Shaped like the page: heading, and the form card. */
export default function Loading() {
	return (
		<main className={styles.main} aria-busy="true">
			<span className={styles.srOnly}>Loading</span>
			<div className={styles.head}>
				<span className={styles.boneTitle} />
				<span className={styles.boneLead} />
			</div>
			<div className={styles.layout}>
				<div className={`${styles.card} ${styles.form}`}>
					{[0, 1, 2, 3].map((row) => (
						<div key={row} className={styles.field}>
							<span className={styles.boneLabel} />
							<span className={styles.boneField} />
						</div>
					))}
				</div>
			</div>
		</main>
	);
}
