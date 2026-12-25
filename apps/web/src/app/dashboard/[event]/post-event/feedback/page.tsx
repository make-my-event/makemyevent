import { FEEDBACK_LABELS, recordId } from "@makemyevent/core";
import type { Metadata } from "next";
import Link from "next/link";
import { eventOver } from "@/lib/after-event";
import { asUser } from "@/lib/db";
import {
	COMMENTS_PAGE,
	feedbackComments,
	feedbackTotals,
} from "@/lib/feedback-results";
import styles from "../../../dashboard.module.css";
import shell from "../../event-shell.module.css";
import { loadManagedEvent } from "../../load-event";
import { exactTime } from "../../overview/time-ago";
import { PostEventBackLink } from "../back-link";
import page from "../email/email-page.module.css";
import look from "./feedback.module.css";

export const metadata: Metadata = {
	title: "Feedback",
	robots: { index: false, follow: false },
};

type Props = {
	params: Promise<{ event: string }>;
	searchParams: Promise<{ before?: string | string[]; id?: string | string[] }>;
};

const count = new Intl.NumberFormat("en-IN");
const one = new Intl.NumberFormat("en-IN", {
	minimumFractionDigits: 1,
	maximumFractionDigits: 1,
});

function plural(n: number, single: string, many: string): string {
	return `${count.format(n)} ${n === 1 ? single : many}`;
}

/** ?before=…&id=… as the last comment shown, or null for the newest. */
function readAfter(
	before: unknown,
	id: unknown,
): { at: Date; id: string } | null {
	if (typeof before !== "string" || typeof id !== "string") return null;
	const at = new Date(before);
	if (Number.isNaN(at.getTime()) || !recordId.safeParse(id).success)
		return null;
	return { at, id };
}

/**
 * Post Event's Feedback: what checked-in guests said when the thank-you
 * email asked for a rating. The totals, a bar for each number, and the
 * comments with names; a rating on its own stays anonymous (the database
 * never hands its name over). Asking is set on the thank-you page.
 */
export default async function FeedbackPage({ params, searchParams }: Props) {
	const [{ event: slug }, query] = await Promise.all([params, searchParams]);
	const event = await loadManagedEvent(slug, "post-event");
	const base = `/dashboard/${encodeURIComponent(event.slug)}/post-event`;
	const over = eventOver(event);

	if (!over || over > new Date())
		return (
			<main>
				<PostEventBackLink slug={event.slug} />
				<h2 className={shell.srOnly}>Feedback</h2>
				<div className={styles.empty}>
					<p className={styles.emptyTitle}>Opens when the event ends</p>
					<p className={styles.emptyBody}>
						Guests are asked for a rating in the thank-you email, which goes
						once the event is over.
					</p>
				</div>
			</main>
		);

	const after = readAfter(query.before, query.id);
	const data = await asUser(event.viewer, async (tx) => {
		const [totals, comments, email] = await Promise.all([
			feedbackTotals(tx, event.id),
			feedbackComments(tx, event.id, after),
			tx.postEventEmail.findUnique({
				where: { eventId_kind: { eventId: event.id, kind: "thank_you" } },
				select: { askRating: true },
			}),
		]);
		return { totals, comments, asking: email?.askRating ?? false };
	});
	const { totals, asking } = data;
	const more = data.comments.length > COMMENTS_PAGE;
	const comments = data.comments.slice(0, COMMENTS_PAGE);
	const last = comments[comments.length - 1];

	const head = (
		<header className={page.head}>
			<h2 className={page.title}>Feedback</h2>
			<p className={page.status}>
				<span className={page.state}>{asking ? "Asking" : "Off"}</span>
				{totals.asked > 0
					? `${count.format(totals.answered)} of ${plural(totals.asked, "guest", "guests")} answered.`
					: asking
						? "Guests are asked when the thank-you email goes."
						: "Not asked yet."}
			</p>
		</header>
	);

	if (totals.answered === 0)
		return (
			<main>
				<PostEventBackLink slug={event.slug} />
				{head}
				<div className={styles.empty}>
					<p className={styles.emptyTitle}>
						{totals.asked > 0 ? "No answers yet" : "Ask guests for a rating"}
					</p>
					<p className={styles.emptyBody}>
						{totals.asked > 0
							? "Answers show here as guests send them. They can answer for 30 days after the email reaches them."
							: asking
								? "The thank-you email asks for a rating. Set when it goes, and answers show here."
								: "Turn on Ask for a rating in the thank-you email. Checked-in guests rate the event 1 to 5 and can add a comment."}
					</p>
					<Link className={styles.emptyAction} href={`${base}/thank-you`}>
						Open the thank-you email
					</Link>
				</div>
			</main>
		);

	const top = Math.max(...totals.counts);
	return (
		<main>
			<PostEventBackLink slug={event.slug} />
			{head}
			<section className={look.summary} aria-labelledby="feedback-average">
				<div className={look.average}>
					<p className={look.averageNumber} id="feedback-average">
						{one.format(totals.average ?? 0)}
						<span className={look.outOf}> out of 5</span>
					</p>
					<p className={look.note}>
						The average from {plural(totals.answered, "guest", "guests")}.
					</p>
					<a className={look.download} href={`${base}/feedback/export`}>
						Download CSV
					</a>
				</div>
				<ol className={look.bars} reversed aria-label="Answers by rating">
					{[5, 4, 3, 2, 1].map((n) => {
						const got = totals.counts[n - 1] ?? 0;
						const share = totals.answered ? got / totals.answered : 0;
						return (
							<li key={n} className={look.bar}>
								<span className={look.barLabel}>
									{n} {FEEDBACK_LABELS[n - 1]}
								</span>
								<span className={look.track} aria-hidden="true">
									<span
										className={look.fill}
										style={{ width: `${top ? (got / top) * 100 : 0}%` }}
									/>
								</span>
								<span className={look.barCount}>
									{count.format(got)}
									<span className={shell.srOnly}>
										{` (${Math.round(share * 100)}%)`}
									</span>
								</span>
							</li>
						);
					})}
				</ol>
			</section>

			<section className={look.comments} aria-labelledby="feedback-comments">
				<h3 className={look.commentsTitle} id="feedback-comments">
					Comments
					<span className={look.commentsCount}>
						{count.format(totals.comments)}
					</span>
				</h3>
				{comments.length === 0 ? (
					<p className={look.note}>
						{after
							? "No older comments."
							: "No one has written a comment yet. Ratings on their own are counted above, without names."}
					</p>
				) : (
					<ul className={look.list}>
						{comments.map((c) => (
							<li key={c.id} className={look.comment}>
								<p className={look.commentHead}>
									<span className={look.name}>{c.guestName}</span>
									<span className={look.rated}>
										{c.rating} · {FEEDBACK_LABELS[c.rating - 1]}
									</span>
									<time
										className={look.when}
										dateTime={c.updatedAt.toISOString()}
									>
										{exactTime(c.updatedAt, event.timeZone)}
									</time>
								</p>
								<p className={look.text}>{c.comment}</p>
							</li>
						))}
					</ul>
				)}
				{after || more ? (
					<nav className={look.pager} aria-label="More comments">
						{after ? (
							<Link className={look.pageLink} href={`${base}/feedback`}>
								Newest comments
							</Link>
						) : null}
						{more && last ? (
							<Link
								className={look.pageLink}
								href={`${base}/feedback?before=${encodeURIComponent(last.updatedAt.toISOString())}&id=${last.id}`}
							>
								Older comments
							</Link>
						) : null}
					</nav>
				) : null}
			</section>
		</main>
	);
}
