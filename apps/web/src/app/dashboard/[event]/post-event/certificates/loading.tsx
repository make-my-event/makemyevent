import { PostEventBackLinkSkeleton } from "../back-link";
import styles from "./certificates.module.css";

/**
 * The certificates page's shape while it loads: the strip, the list, the
 * open certificate, as Tickets. Its own, so Post Event's cards don't stand
 * in for it.
 */
export default function CertificatesLoading() {
	return (
		<main aria-busy="true">
			<span className={styles.srOnly} role="status">
				Loading certificates
			</span>
			<PostEventBackLinkSkeleton />
			<div className={styles.page} aria-hidden="true">
				<span className={`${styles.bone} ${styles.boneStrip}`} />
				<div className={styles.columns}>
					<span className={`${styles.bone} ${styles.boneList}`} />
					<span className={`${styles.bone} ${styles.boneDetail}`} />
				</div>
			</div>
		</main>
	);
}
