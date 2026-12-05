import { TeamCardSkeleton } from "@/app/dashboard/[event]/overview/team-card";
import form from "../../../new/org.module.css";
import styles from "../settings.module.css";

/** Shaped like Team members: the heading, then the card. */
export default function Loading() {
	return (
		<div className={styles.profile} aria-busy="true">
			<span className={styles.srOnly}>Loading</span>
			<div className={styles.headText} aria-hidden="true">
				<span className={form.boneTitle} />
				<span className={form.boneLead} />
			</div>
			<TeamCardSkeleton />
		</div>
	);
}
