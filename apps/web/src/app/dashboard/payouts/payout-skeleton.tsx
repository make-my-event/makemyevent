import styles from "./payouts.module.css";

/** Sized like the saved details card. */
export function PayoutDetailsSkeleton() {
	return (
		<div className={styles.card} aria-busy="true">
			<span className={styles.srOnly}>Loading payout details</span>
			<div aria-hidden="true" className={styles.form}>
				<span className={`${styles.bone} ${styles.boneTitle}`} />
				<span className={`${styles.bone} ${styles.boneLine}`} />
				<span className={`${styles.bone} ${styles.boneBlock}`} />
			</div>
		</div>
	);
}
