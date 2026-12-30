import form from "../new/org.module.css";
import styles from "./settings.module.css";

/** Sized like the head, so nothing moves when the name arrives. */
export function HeadSkeleton() {
	return (
		<div className={styles.head} aria-hidden="true">
			<div className={styles.headStart}>
				<span className={styles.back} />
				<div className={styles.headText}>
					<span className={form.boneTitle} />
					<span className={form.boneLead} />
				</div>
			</div>
		</div>
	);
}
