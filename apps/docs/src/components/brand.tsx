import styles from "./brand.module.css";

/** The logo with "Docs" beside it, for the top of the sidebar. */
export function Brand() {
	return (
		<span className={styles.brand}>
			<span className={styles.symbol} />
			<span className={`${styles.wordmark} ${styles.onLight}`} />
			<span className={`${styles.wordmark} ${styles.onDark}`} />
			<span className={styles.srOnly}>MakeMyEvent</span>
			<span className={styles.label}>Docs</span>
		</span>
	);
}
