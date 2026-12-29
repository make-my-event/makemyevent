import { PayoutDetailsSkeleton } from "@/app/dashboard/payouts/payout-skeleton";
import styles from "@/app/dashboard/payouts/payouts.module.css";

export default function Loading() {
	return (
		<main className={styles.accountPage}>
			<h1 className={styles.pageTitle}>Payouts and billing</h1>
			<PayoutDetailsSkeleton />
		</main>
	);
}
