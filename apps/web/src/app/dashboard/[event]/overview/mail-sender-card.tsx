import Link from "next/link";
import { MailIcon, RightIcon } from "@/components/icons";
import styles from "./mail-sender-card.module.css";

const day = new Intl.DateTimeFormat("en-IN", {
	day: "numeric",
	month: "short",
});

/**
 * One line under Share, on an organization's event: which address its guest
 * emails (passes, cancellations, offers, invites) come from, so organizers
 * who never open the organization's settings still find custom mail. Its
 * owner and admins get the line as a link to Email settings; the rest of
 * the team reads it. Personal events have no custom mail, so no line.
 *
 *   [✉] Guest emails come from MakeMyEvent’s address.
 *       Send them from IEDC’s own address instead.                  ›
 */
export function MailSenderCard({
	orgName,
	emailHref,
	fromAddress,
	canManage,
	failedAt,
}: {
	orgName: string;
	emailHref: string;
	/** The organization's own sender; null while emails go from MakeMyEvent. */
	fromAddress: string | null;
	canManage: boolean;
	/** When its server last failed (shown 7 days), for those who can fix it. */
	failedAt: number | null;
}) {
	const text = fromAddress ? (
		failedAt && canManage ? (
			<>
				{orgName}’s mail server failed on {day.format(new Date(failedAt))}, so
				emails went from MakeMyEvent’s address. Check the settings.
			</>
		) : (
			<>
				Guest emails are sent from <strong>{fromAddress}</strong>.
			</>
		)
	) : canManage ? (
		<>
			Guest emails come from MakeMyEvent’s address. Send them from {orgName}’s
			own address instead.
		</>
	) : (
		<>
			Guest emails come from MakeMyEvent’s address. {orgName}’s owner or an
			admin can switch them to its own address.
		</>
	);

	const body = (
		<>
			<span className={styles.icon} aria-hidden="true">
				<MailIcon />
			</span>
			<span className={styles.text}>{text}</span>
		</>
	);

	return canManage ? (
		<Link className={`${styles.card} ${styles.link}`} href={emailHref}>
			{body}
			<RightIcon className={styles.go} />
		</Link>
	) : (
		<p className={styles.card}>{body}</p>
	);
}
