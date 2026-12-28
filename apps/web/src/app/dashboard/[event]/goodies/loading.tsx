import styles from "./goodies.module.css";

/** The section's shape while it loads: the card with three items. */
export default function GoodiesLoading() {
	return (
		<main aria-busy="true">
			<span className={styles.srOnly}>Loading goodies</span>
			<div className={styles.card} aria-hidden="true">
				<span className={`${styles.bone} ${styles.boneHead}`} />
				<span className={`${styles.bone} ${styles.boneRow}`} />
				<span className={`${styles.bone} ${styles.boneRow}`} />
				<span className={`${styles.bone} ${styles.boneRow}`} />
			</div>
		</main>
	);
}
