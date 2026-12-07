import { PayoutDetailsSkeleton } from "@/app/dashboard/payouts/payout-skeleton";
import styles from "../settings.module.css";

export default function Loading() {
	return (
		<div className={styles.profile}>
			<PayoutDetailsSkeleton />
		</div>
	);
}
