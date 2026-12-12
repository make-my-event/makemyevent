import styles from "./mail.module.css";

/** Sized like the card: its title, the lead, the settings. */
export default function Loading() {
	return (
		<div className={styles.card} aria-busy="true">
			<span className={styles.srOnly} role="status">
				Loading email settings
			</span>
			<span
				className={`${styles.bone} ${styles.boneTitle}`}
				aria-hidden="true"
			/>
			<span
				className={`${styles.bone} ${styles.boneLine}`}
				aria-hidden="true"
			/>
			<span
				className={`${styles.bone} ${styles.boneLine}`}
				aria-hidden="true"
			/>
		</div>
	);
}
