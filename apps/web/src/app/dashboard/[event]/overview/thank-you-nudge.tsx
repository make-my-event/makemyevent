import Link from "next/link";
import { MailIcon, RightIcon } from "@/components/icons";
import styles from "./thank-you-nudge.module.css";

const count = new Intl.NumberFormat("en-IN");

/**
 * Once the event is over, while its thank-you email is still off and
 * someone was checked in: one line to it. Gone once it is scheduled or
 * sent (the plan's nudge; Post Event's card says the same).
 */
export function ThankYouNudge({
	slug,
	guests,
}: {
	slug: string;
	guests: number;
}) {
	return (
		<Link
			className={styles.nudge}
			href={`/dashboard/${encodeURIComponent(slug)}/post-event/thank-you`}
		>
			<span className={styles.icon} aria-hidden="true">
				<MailIcon />
			</span>
			<span className={styles.text}>
				Your event is over. Send a thank-you email to the {count.format(guests)}{" "}
				{guests === 1 ? "guest" : "guests"} who came.
			</span>
			<RightIcon className={styles.go} aria-hidden="true" />
		</Link>
	);
}
