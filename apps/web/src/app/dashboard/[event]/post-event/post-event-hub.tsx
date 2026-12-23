import Link from "next/link";
import {
	AwardIcon,
	ChatIcon,
	ImageIcon,
	MailIcon,
	RightIcon,
} from "@/components/icons";
import styles from "./post-event.module.css";

export type PostEventCounts = {
	certificates: number;
	/** Set to go, not sent yet. */
	scheduled: number;
	sent: number;
	/** Guests holding a certificate (not revoked, not tests). */
	issued: number;
	/** Name fixes guests asked for, waiting for an answer. */
	fixes: number;
	/** Confirmed guests who were checked in: the thank-you email's. */
	checkedIn: number;
	/** Confirmed guests who weren't: the sorry email's. */
	notCheckedIn: number;
	thankYou: EmailState;
	/** Thank-you emails sent so far. */
	thankYouSent: number;
	missed: EmailState;
	/** Sorry emails sent so far. */
	missedSent: number;
	/** Photos and recap's two links, set or not. */
	recap: { video: boolean; album: boolean };
	feedback: {
		/** The thank-you's "Ask for a rating" is on. */
		asking: boolean;
		asked: number;
		answered: number;
		average: number | null;
	};
};

export type EmailState = "off" | "scheduled" | "sent";

const count = new Intl.NumberFormat("en-IN");

function plural(n: number, one: string, many: string): string {
	return `${count.format(n)} ${n === 1 ? one : many}`;
}

/** What the Certificates card says of them now. */
function certificateLine(c: PostEventCounts): string {
	if (c.certificates === 0)
		return "Upload your own design and place each guest's name on it.";
	const parts = [plural(c.certificates, "certificate", "certificates")];
	if (c.sent > 0) parts.push(`sent to ${plural(c.issued, "guest", "guests")}`);
	if (c.scheduled > 0) parts.push(`${count.format(c.scheduled)} scheduled`);
	if (c.sent === 0 && c.scheduled === 0) parts.push("not sent yet");
	return parts.join(", ");
}

/** What an email's card says once the event is over. */
function emailLine(
	state: EmailState,
	sent: number,
	audience: number,
	who: [string, string],
	nobody: string,
	doing: string,
): string {
	if (state === "sent") return `Sent to ${plural(sent, "guest", "guests")}.`;
	if (state === "scheduled")
		return `Scheduled for ${plural(audience, who[0], who[1])}.`;
	if (audience === 0) return nobody;
	return `Off. ${plural(audience, who[0], who[1])} ${doing}.`;
}

/** What the Feedback card says once the event is over. */
function feedbackLine(f: PostEventCounts["feedback"]): string {
	if (f.answered > 0 && f.average !== null)
		return `${f.average.toFixed(1)} average from ${plural(f.answered, "guest", "guests")}.`;
	if (f.asked > 0)
		return `Asked ${plural(f.asked, "guest", "guests")}. No answers yet.`;
	if (f.asking) return "Asked in the thank-you email, once it goes.";
	return "Off. Turn it on in the thank-you email.";
}

/** What the Photos and recap card says: which links are set. */
function recapLine(r: PostEventCounts["recap"]): string {
	if (r.video && r.album) return "Recap video and photo album added.";
	if (r.video) return "Recap video added.";
	if (r.album) return "Photo album added.";
	return "Not added. Links to the recap video and photo album.";
}

/**
 * Post Event's cards: one for each thing an event does after it ends. A
 * link to its own page that says where it stands; the emails and Feedback
 * stay closed until the event ends, marked "After the event".
 *
 *   ┌ Certificates            [1 name fix] ┐ ┌ Thank-you email   After… ┐
 *   │ 2 certificates, sent to 120 guests ›│ │ Opens when the event ends │
 *   └─────────────────────────────────────┘ └──────────────────────────┘
 */
export function PostEventHub({
	slug,
	counts,
	over,
}: {
	slug: string;
	counts: PostEventCounts;
	/** The event has ended: the emails after it open. */
	over: boolean;
}) {
	const base = `/dashboard/${encodeURIComponent(slug)}/post-event`;
	return (
		<ul className={styles.cards}>
			<li>
				<Link
					className={`${styles.card} ${styles.cardLink}`}
					href={`${base}/certificates`}
				>
					<span className={styles.icon} aria-hidden="true">
						<AwardIcon />
					</span>
					<span className={styles.text}>
						<span className={styles.titleRow}>
							<h3 className={styles.title}>Certificates</h3>
							{counts.fixes > 0 ? (
								<span className={styles.badge}>
									{plural(counts.fixes, "name fix", "name fixes")}
								</span>
							) : null}
						</span>
						<span className={styles.body}>{certificateLine(counts)}</span>
					</span>
					<RightIcon className={styles.go} />
				</Link>
			</li>
			<EmailCard
				over={over}
				href={`${base}/thank-you`}
				title="Thank-you email"
				closed="Opens when the event ends. Goes to guests who were checked in."
				line={emailLine(
					counts.thankYou,
					counts.thankYouSent,
					counts.checkedIn,
					["checked-in guest", "checked-in guests"],
					"No one was checked in, so there's no one to thank.",
					"to thank",
				)}
			/>
			<EmailCard
				icon={ChatIcon}
				over={over}
				href={`${base}/feedback`}
				title="Feedback"
				closed="Opens when the event ends. Guests rate it 1 to 5 from the thank-you email."
				line={feedbackLine(counts.feedback)}
			/>
			<EmailCard
				over={over}
				href={`${base}/sorry`}
				title="Sorry we missed you"
				closed="Opens when the event ends. Goes to confirmed guests who weren't checked in."
				line={emailLine(
					counts.missed,
					counts.missedSent,
					counts.notCheckedIn,
					["confirmed guest", "confirmed guests"],
					"Every confirmed guest was checked in.",
					"not checked in",
				)}
			/>
			{/* Open before the event too: the links can be ready when it ends. */}
			<EmailCard
				icon={ImageIcon}
				over
				href={`${base}/photos`}
				title="Photos and recap"
				closed=""
				line={recapLine(counts.recap)}
			/>
		</ul>
	);
}

/** A card that is closed until the event ends, then a link to its page. */
function EmailCard({
	icon: Icon = MailIcon,
	over,
	href,
	title,
	closed,
	line,
}: {
	icon?: typeof MailIcon;
	over: boolean;
	href: string;
	title: string;
	closed: string;
	line: string;
}) {
	return (
		<li>
			{over ? (
				<Link className={`${styles.card} ${styles.cardLink}`} href={href}>
					<span className={styles.icon} aria-hidden="true">
						<Icon />
					</span>
					<span className={styles.text}>
						<span className={styles.titleRow}>
							<h3 className={styles.title}>{title}</h3>
						</span>
						<span className={styles.body}>{line}</span>
					</span>
					<RightIcon className={styles.go} />
				</Link>
			) : (
				<div className={styles.card} data-later="">
					<span className={styles.icon} aria-hidden="true">
						<Icon />
					</span>
					<span className={styles.text}>
						<span className={styles.titleRow}>
							<h3 className={styles.title}>{title}</h3>
							<span className={styles.soonTag}>After the event</span>
						</span>
						<span className={styles.body}>{closed}</span>
					</span>
				</div>
			)}
		</li>
	);
}
