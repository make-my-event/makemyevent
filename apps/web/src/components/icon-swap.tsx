import styles from "./ui/ui.module.css";

/**
 * Two icons in one place, the second turning in as the first turns out:
 * a copy icon becoming a tick, say. Both stay in the page, stacked, so the
 * change is a transition that reverses mid-way if `swapped` flips back.
 * Decoration only: the caller still says the result in words (a live region
 * or a label), since a moving picture is not an announcement.
 */
export function IconSwap({
	swapped,
	from,
	to,
}: {
	swapped: boolean;
	from: React.ReactNode;
	to: React.ReactNode;
}) {
	return (
		<span className={styles.iconSwap} data-swapped={swapped} aria-hidden="true">
			<span className={styles.iconFrom}>{from}</span>
			<span className={styles.iconTo}>{to}</span>
		</span>
	);
}
