import { TeamCardSkeleton } from "@/app/dashboard/[event]/overview/team-card";
import form from "../new/org.module.css";
import styles from "./settings.module.css";

/** Shaped like Overview: the profile card, then the team. */
export default function Loading() {
	return (
		<div className={styles.profile} aria-busy="true">
			<span className={styles.srOnly}>Loading</span>
			<div className={`${form.card} ${styles.view}`} aria-hidden="true">
				<span className={form.boneLabel} />
				<div className={styles.viewBody}>
					<span className={styles.viewMark} />
					<div className={styles.viewText}>
						<span className={form.boneTitle} />
						<span className={form.boneLead} />
						<span className={form.boneLabel} />
					</div>
				</div>
			</div>
			<TeamCardSkeleton />
		</div>
	);
}
