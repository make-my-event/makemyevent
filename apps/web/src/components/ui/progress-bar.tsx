import styles from "./ui.module.css";

/**
 * A thin bar for how far something has got, `share` from 0 to 1. It is
 * decoration: the words beside it (a live region) say what is happening,
 * so screen readers are not read a new percentage on every step.
 */
export function ProgressBar({
	share,
	inline = false,
	className,
}: {
	share: number;
	/** Inside a line of text, beside the words, rather than a block. */
	inline?: boolean;
	className?: string | undefined;
}) {
	const clamped = Math.min(1, Math.max(0, share));
	const classes = [
		styles.progress,
		inline ? styles.progressInline : "",
		className,
	]
		.filter(Boolean)
		.join(" ");
	return (
		<span className={classes} aria-hidden="true">
			<span
				className={styles.progressFill}
				style={{ "--progress": clamped } as React.CSSProperties}
			/>
		</span>
	);
}
