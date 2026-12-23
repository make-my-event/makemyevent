import shell from "../../event-shell.module.css";
import { PostEventBackLinkSkeleton } from "../back-link";
import page from "../email/email-page.module.css";
import styles from "./photos.module.css";

/** The Photos and recap page while it loads: back link, head, the card. */
export default function PhotosLoading() {
	return (
		<main aria-busy="true">
			<p className={shell.srOnly} role="status">
				Loading photos and recap
			</p>
			<PostEventBackLinkSkeleton />
			<span className={page.boneHead} aria-hidden="true" />
			<span className={styles.boneCard} aria-hidden="true" />
		</main>
	);
}
