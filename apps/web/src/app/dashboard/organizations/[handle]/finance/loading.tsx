import styles from "./org-finance.module.css";

/** Sized like the page: the summary and payout card, then the events. */
export default function Loading() {
	return (
		<div className={styles.page} aria-busy="true">
			<span className={styles.srOnly} role="status">
				Loading finance
			</span>
			<div className={styles.top}>
				<div className={styles.card} aria-hidden="true">
					<div className={styles.header}>
						<span className={`${styles.bone} ${styles.boneTitle}`} />
					</div>
					<div className={styles.tiles}>
						<span className={`${styles.bone} ${styles.boneTile}`} />
						<span className={`${styles.bone} ${styles.boneTile}`} />
						<span className={`${styles.bone} ${styles.boneTile}`} />
						<span className={`${styles.bone} ${styles.boneTile}`} />
					</div>
					<div className={styles.withdraw}>
						<span className={`${styles.bone} ${styles.boneLine}`} />
					</div>
				</div>
				<div className={styles.card} aria-hidden="true">
					<div className={styles.header}>
						<span className={`${styles.bone} ${styles.boneTitle}`} />
					</div>
					<span className={`${styles.bone} ${styles.boneTable}`} />
				</div>
			</div>
			<div className={styles.card} aria-hidden="true">
				<div className={styles.header}>
					<span className={`${styles.bone} ${styles.boneTitle}`} />
				</div>
				<span className={`${styles.bone} ${styles.boneTable}`} />
			</div>
		</div>
	);
}
