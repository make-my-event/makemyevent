import shell from "../event-shell.module.css";
import styles from "./post-event.module.css";

/** Post Event while it loads: its five cards' frames, at their size. */
export default function PostEventLoading() {
	return (
		<main aria-busy="true">
			<p className={shell.srOnly} role="status">
				Loading Post Event
			</p>
			<ul className={styles.cards} aria-hidden="true">
				{[0, 1, 2, 3, 4].map((n) => (
					<li key={n}>
						<div className={styles.card} data-later={n > 0 ? "" : undefined}>
							<span className={styles.icon} />
							<span className={styles.text}>
								<span className={`${styles.bone} ${styles.boneTitle}`} />
								<span className={`${styles.bone} ${styles.boneBody}`} />
							</span>
						</div>
					</li>
				))}
			</ul>
		</main>
	);
}
