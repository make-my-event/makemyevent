import Link from "next/link";
import { AwardIcon, ChatIcon, ImageIcon, MailIcon } from "@/components/icons";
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

/** A card's short line, and the number in its corner when one means something. */
type CardState = { line: string; count?: { n: number; of: string } };

function certificateCard(c: PostEventCounts): CardState {
	if (c.fixes > 0)
		return {
			line: `${plural(c.fixes, "name fix", "name fixes")} to check`,
			...(c.sent > 0 ? { count: { n: c.issued, of: "guests have one" } } : {}),
		};
	if (c.certificates === 0) return { line: "Add a design" };
	if (c.sent > 0)
		return { line: "Sent", count: { n: c.issued, of: "guests have one" } };
	if (c.scheduled > 0) return { line: "Scheduled" };
	return { line: "Not sent yet" };
}

function emailCard(
	state: EmailState,
	sent: number,
	audience: number,
	nobody: string,
	waiting: string,
): CardState {
	if (state === "sent") return { line: "Sent", count: { n: sent, of: "sent" } };
	if (state === "scheduled")
		return { line: "Scheduled", count: { n: audience, of: waiting } };
	if (audience === 0) return { line: nobody };
	return { line: "Off", count: { n: audience, of: waiting } };
}

function feedbackCard(f: PostEventCounts["feedback"]): CardState {
	if (f.answered > 0 && f.average !== null)
		return {
			line: `${f.average.toFixed(1)} average`,
			count: { n: f.answered, of: "answers" },
		};
	if (f.asked > 0) return { line: "No answers yet" };
	if (f.asking) return { line: "In the thank-you email" };
	return { line: "Off" };
}

function recapCard(r: PostEventCounts["recap"]): CardState {
	if (r.video && r.album) return { line: "Video and photos added" };
	if (r.video) return { line: "Video added" };
	if (r.album) return { line: "Photos added" };
	return { line: "Not added yet" };
}

/**
 * Post Event's cards, in one row: one for each thing an event does after it
 * ends, each a link to its own page with a short line on where it stands and,
 * where one means something, a number in its corner. The emails and Feedback
 * stay closed (dashed) until the event ends. On a narrow screen the row wraps.
 *
 *   [◎ Certificates  120] [✉ Thank-you  98] [▢ Feedback] [✉ Sorry…] [▣ Photos…]
 *   [  Sent              ] [  Sent         ] [  Off      ] [  Off    ] [  Not…    ]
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
			<Card
				icon={AwardIcon}
				open
				href={`${base}/certificates`}
				title="Certificates"
				state={certificateCard(counts)}
			/>
			<Card
				icon={MailIcon}
				open={over}
				href={`${base}/thank-you`}
				title="Thank-you email"
				state={emailCard(
					counts.thankYou,
					counts.thankYouSent,
					counts.checkedIn,
					"No one checked in",
					"checked-in guests",
				)}
			/>
			<Card
				icon={ChatIcon}
				open={over}
				href={`${base}/feedback`}
				title="Feedback"
				state={feedbackCard(counts.feedback)}
			/>
			<Card
				icon={MailIcon}
				open={over}
				href={`${base}/sorry`}
				title="Sorry we missed you"
				state={emailCard(
					counts.missed,
					counts.missedSent,
					counts.notCheckedIn,
					"Everyone came",
					"guests not checked in",
				)}
			/>
			{/* Open before the event too: the links can be ready when it ends. */}
			<Card
				icon={ImageIcon}
				open
				href={`${base}/photos`}
				title="Photos and recap"
				state={recapCard(counts.recap)}
			/>
		</ul>
	);
}

/** One card: a link once open; before the event ends, a dashed "After the event". */
function Card({
	icon: Icon,
	open,
	href,
	title,
	state,
}: {
	icon: typeof MailIcon;
	open: boolean;
	href: string;
	title: string;
	state: CardState;
}) {
	const inside = (
		<>
			<span className={styles.icon} aria-hidden="true">
				<Icon />
			</span>
			<span className={styles.text}>
				<h3 className={styles.title}>{title}</h3>
				<span className={styles.body}>
					{open ? state.line : "After the event"}
				</span>
			</span>
			{open && state.count ? (
				<span className={styles.count}>
					{count.format(state.count.n)}
					<span className={styles.srOnly}> {state.count.of}</span>
				</span>
			) : null}
		</>
	);
	return (
		<li>
			{open ? (
				<Link className={`${styles.card} ${styles.cardLink}`} href={href}>
					{inside}
				</Link>
			) : (
				<div className={styles.card} data-later="">
					{inside}
				</div>
			)}
		</li>
	);
}
