import form from "../../../new/org.module.css";
import styles from "../settings.module.css";

/** Shaped like Danger zone: the heading and two cards. */
export default function Loading() {
	return (
		<div className={styles.profile} aria-busy="true">
			<span className={styles.srOnly}>Loading</span>
			<span className={form.boneTitle} aria-hidden="true" />
			{[0, 1].map((n) => (
				<div key={n} className={styles.dangerCard} aria-hidden="true">
					<div className={styles.dangerText}>
						<span className={form.boneLabel} />
						<span className={form.boneLead} />
					</div>
				</div>
			))}
		</div>
	);
}
