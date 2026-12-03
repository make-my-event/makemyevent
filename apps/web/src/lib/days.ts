/** Calendar days as "2026-11-24", the form date inputs and comparisons use. */

/** The calendar day an instant falls on, in a given zone. */
export function dayIn(instant: Date, timeZone: string): string {
	return new Intl.DateTimeFormat("en-CA", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).format(instant);
}

/** Today on this device's own calendar. For the browser. */
export function localToday(): string {
	const now = new Date();
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
