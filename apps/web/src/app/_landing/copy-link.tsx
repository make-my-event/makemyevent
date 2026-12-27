"use client";

import { useCopy } from "@/components/ui/use-copy";
import styles from "../landing.module.css";

/** Copies the sample event link, and says so afterwards. */
export function CopyLink({ url }: { url: string }) {
	const { copied, copy } = useCopy();

	return (
		<div className={styles.copyRow}>
			<button
				type="button"
				className={`${styles.btn} ${styles.btnSecondary} ${styles.btnCompact}`}
				onClick={() => copy(`https://${url}`)}
			>
				{copied ? "Link copied" : "Copy link"}
			</button>
			<span className={styles.note} aria-live="polite">
				{copied
					? "Copied to your clipboard."
					: "For the poster, the group chat and the bio."}
			</span>
		</div>
	);
}
