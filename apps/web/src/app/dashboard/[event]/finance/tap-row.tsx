import styles from "./finance.module.css";

/** "1 Dec, 11:07 am" in the event's zone: short enough for a phone row. */
export function shortTime(at: Date, timeZone: string | null): string {
	return new Intl.DateTimeFormat("en-IN", {
		day: "numeric",
		month: "short",
		hour: "numeric",
		minute: "2-digit",
		timeZone: timeZone ?? "Asia/Kolkata",
	}).format(at);
}

/** One label and value inside an opened phone row. */
export function TapLine({
	label,
	value,
	mono = false,
}: {
	label: string;
	value: string;
	mono?: boolean;
}) {
	return (
		<div className={styles.tapLine}>
			<dt>{label}</dt>
			<dd className={mono ? styles.tapMono : undefined}>{value}</dd>
		</div>
	);
}
