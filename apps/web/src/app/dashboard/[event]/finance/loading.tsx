import styles from "./finance.module.css";

/** The section's shape while it loads: the summary, then a table card. */
export default function FinanceLoading() {
	return (
		<main className={styles.page} aria-busy="true">
			<span className={styles.srOnly}>Loading finance</span>
			<div className={styles.card} aria-hidden="true">
				<div className={styles.header}>
					<span className={`${styles.bone} ${styles.boneTitle}`} />
				</div>
				<div className={styles.tiles}>
					{[0, 1, 2, 3, 4].map((tile) => (
						<span key={tile} className={`${styles.bone} ${styles.boneTile}`} />
					))}
				</div>
				<div className={styles.withdraw}>
					<span className={`${styles.bone} ${styles.boneTitle}`} />
				</div>
			</div>
			<div className={styles.card} aria-hidden="true">
				<div className={styles.header}>
					<span className={`${styles.bone} ${styles.boneTitle}`} />
				</div>
				<span className={`${styles.bone} ${styles.boneTable}`} />
			</div>
		</main>
	);
}
