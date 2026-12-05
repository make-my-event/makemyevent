import styles from "./org.module.css";

/** Shaped like the page: heading, the form card and the preview card. */
export default function Loading() {
	return (
		<main className={styles.main} aria-busy="true">
			<span className={styles.srOnly}>Loading</span>
			<div className={styles.head}>
				<span className={styles.boneTitle} />
				<span className={styles.boneLead} />
			</div>
			<div className={styles.layout}>
				<div className={`${styles.card} ${styles.form}`}>
					{[0, 1, 2, 3].map((row) => (
						<div key={row} className={styles.field}>
							<span className={styles.boneLabel} />
							<span className={styles.boneField} />
						</div>
					))}
				</div>
				<div className={styles.aside}>
					<p className={styles.previewLabel}>Preview</p>
					<div className={`${styles.card} ${styles.preview}`}>
						<div className={styles.previewTop}>
							<span className={styles.boneMark} />
							<span className={styles.boneLabel} />
						</div>
						<span className={styles.boneField} />
					</div>
				</div>
			</div>
		</main>
	);
}
