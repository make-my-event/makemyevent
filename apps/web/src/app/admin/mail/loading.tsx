import styles from "@/app/dashboard/payouts/payouts.module.css";
import admin from "../withdrawals/admin.module.css";

export default function Loading() {
	return (
		<main className={admin.page} aria-busy="true">
			<span className={styles.srOnly}>Loading mail access</span>
			<span className={`${styles.bone} ${styles.boneTitle}`} />
			<span className={`${styles.bone} ${styles.boneBlock}`} />
			<span className={`${styles.bone} ${styles.boneBlock}`} />
		</main>
	);
}
