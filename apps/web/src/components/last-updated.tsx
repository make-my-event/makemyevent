import styles from "@/app/content.module.css";

const dayFormat = new Intl.DateTimeFormat("en-IN", {
	day: "numeric",
	month: "long",
	year: "numeric",
	timeZone: "UTC",
});

/** "Last updated 28 December 2026", under a content page's heading. */
export function LastUpdated({ date }: { date: string }) {
	return (
		<p className={styles.updated}>
			Last updated{" "}
			<time dateTime={date}>{dayFormat.format(new Date(date))}</time>
		</p>
	);
}
