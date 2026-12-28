"use client";

import { IconSwap } from "@/components/icon-swap";
import { LinkIcon, TickIcon } from "@/components/icons";
import { useCopy } from "@/components/ui/use-copy";
import styles from "./events.module.css";

/**
 * Copies the event's public link. An icon on screen, so the result is said
 * twice: the icon turns into a tick, and a live region reads it out. The
 * label does not change, so the button's accessible name stays what it does.
 */
export function CopyEventLink({ url, title }: { url: string; title: string }) {
	const { copied, copy } = useCopy();

	return (
		<>
			<button
				type="button"
				className={styles.action}
				onClick={() => copy(url)}
				title="Copy link"
			>
				<span className={styles.srOnly}>Copy link to {title}</span>
				<IconSwap
					swapped={copied}
					from={<LinkIcon />}
					to={<TickIcon className={styles.copiedIcon} />}
				/>
			</button>
			<span className={styles.srOnly} aria-live="polite">
				{copied ? "Link copied" : ""}
			</span>
		</>
	);
}
