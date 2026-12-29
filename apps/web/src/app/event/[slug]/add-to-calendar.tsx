"use client";

import { PickMenu } from "@/components/ui/pick-menu";
import styles from "./event-page.module.css";

const OPTIONS = [
	{ value: "google", label: "Google Calendar" },
	{ value: "outlook", label: "Outlook" },
	{ value: "ics", label: "Apple / other (.ics)" },
] as const;

/**
 * Add to calendar, under the event's date: Google Calendar and Outlook open
 * in a new tab with the event filled in; the .ics file covers Apple Calendar
 * and everything else.
 */
export function AddToCalendar({
	google,
	outlook,
	ics,
}: {
	google: string;
	outlook: string;
	/** This site's .ics address for the event. */
	ics: string;
}) {
	return (
		<PickMenu
			groups={[{ options: OPTIONS }]}
			className={styles.calendarButton}
			onPick={(choice) => {
				if (choice === "ics") window.location.assign(ics);
				else
					window.open(
						choice === "google" ? google : outlook,
						"_blank",
						"noopener,noreferrer",
					);
			}}
		>
			Add to calendar
		</PickMenu>
	);
}
