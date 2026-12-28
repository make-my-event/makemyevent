import styles from "../finance.module.css";

/** The attempts list while it loads: a header and a table. */
export default function PaymentAttemptsLoading() {
	return (
		<main className={styles.page} aria-busy="true">
			<span className={styles.srOnly}>Loading payment attempts</span>
			<div className={styles.card} aria-hidden="true">
				<div className={styles.header}>
					<span className={`${styles.bone} ${styles.boneTitle}`} />
				</div>
				<span className={`${styles.bone} ${styles.boneTable}`} />
			</div>
		</main>
	);
}
