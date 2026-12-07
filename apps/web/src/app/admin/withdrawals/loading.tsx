import styles from "@/app/dashboard/payouts/payouts.module.css";
import admin from "./admin.module.css";

export default function Loading() {
	return (
		<main className={admin.page} aria-busy="true">
			<span className={styles.srOnly}>Loading withdrawals</span>
			<span className={`${styles.bone} ${styles.boneTitle}`} />
			<span className={`${styles.bone} ${styles.boneBlock}`} />
			<span className={`${styles.bone} ${styles.boneBlock}`} />
		</main>
	);
}
