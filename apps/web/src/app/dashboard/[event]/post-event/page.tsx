import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { eventOver } from "@/lib/after-event";
import { asUser } from "@/lib/db";
import { feedbackTotals } from "@/lib/feedback-results";
import shell from "../event-shell.module.css";
import { loadManagedEvent } from "../load-event";
import {
	type EmailState,
	type PostEventCounts,
	PostEventHub,
} from "./post-event-hub";

export const metadata: Metadata = {
	title: "Post Event",
	robots: { index: false, follow: false },
};

type Props = {
	params: Promise<{ event: string }>;
	searchParams: Promise<{ c?: string }>;
};

/**
 * Post Event: everything an event does once it is over, one card each.
 * Each opens its own page (certificates/ so far), so this one asks only for
 * a few counts. Before this was the certificates page, a link to one
 * certificate (?c=) went here; it still lands on that certificate.
 */
export default async function PostEventPage({ params, searchParams }: Props) {
	const { event: slug } = await params;
	const { c } = await searchParams;
	if (typeof c === "string")
		redirect(
			`/dashboard/${encodeURIComponent(slug)}/post-event/certificates?${new URLSearchParams({ c })}`,
		);
	const event = await loadManagedEvent(slug, "post-event");
	const over = eventOver(event);
	const ended = over !== null && over <= new Date();

	const counts = await asUser(event.viewer, async (tx) => {
		const [row] = await tx.$queryRaw<
			{
				certificates: bigint;
				scheduled: bigint;
				sent: bigint;
				issued: bigint;
				fixes: bigint;
				checked_in: bigint;
				not_checked_in: bigint;
				thank_you_state: string | null;
				thank_you_sent: bigint;
				missed_state: string | null;
				missed_sent: bigint;
			}[]
		>`
			SELECT
				(SELECT count(*) FROM certificates
					WHERE event_id = ${event.id}::uuid) AS certificates,
				(SELECT count(*) FROM certificates
					WHERE event_id = ${event.id}::uuid AND send_mode IS NOT NULL
						AND first_sent_at IS NULL) AS scheduled,
				(SELECT count(*) FROM certificates
					WHERE event_id = ${event.id}::uuid
						AND first_sent_at IS NOT NULL) AS sent,
				(SELECT count(*) FROM certificate_issues
					WHERE event_id = ${event.id}::uuid AND NOT is_test
						AND revoked_at IS NULL) AS issued,
				(SELECT count(*) FROM certificate_name_fixes
					WHERE event_id = ${event.id}::uuid AND state = 'pending') AS fixes,
				(SELECT count(DISTINCT c.registration_id) FROM check_ins c
					JOIN registrations r
						ON r.id = c.registration_id AND r.event_id = c.event_id
					WHERE c.event_id = ${event.id}::uuid
						AND r.status = 'confirmed') AS checked_in,
				(SELECT count(*) FROM registrations r
					WHERE r.event_id = ${event.id}::uuid AND r.status = 'confirmed'
						AND NOT EXISTS (SELECT 1 FROM check_ins c
							WHERE c.registration_id = r.id AND c.event_id = r.event_id))
					AS not_checked_in,
				(SELECT CASE WHEN first_sent_at IS NOT NULL THEN 'sent'
						WHEN send_at IS NOT NULL THEN 'scheduled' ELSE 'off' END
					FROM post_event_emails
					WHERE event_id = ${event.id}::uuid AND kind = 'thank_you')
					AS thank_you_state,
				(SELECT count(*) FROM post_event_email_sends s
					JOIN post_event_emails e
						ON e.id = s.email_id AND e.event_id = s.event_id
					WHERE e.event_id = ${event.id}::uuid AND e.kind = 'thank_you'
						AND s.sent_at IS NOT NULL) AS thank_you_sent,
				(SELECT CASE WHEN first_sent_at IS NOT NULL THEN 'sent'
						WHEN send_at IS NOT NULL THEN 'scheduled' ELSE 'off' END
					FROM post_event_emails
					WHERE event_id = ${event.id}::uuid AND kind = 'missed')
					AS missed_state,
				(SELECT count(*) FROM post_event_email_sends s
					JOIN post_event_emails e
						ON e.id = s.email_id AND e.event_id = s.event_id
					WHERE e.event_id = ${event.id}::uuid AND e.kind = 'missed'
						AND s.sent_at IS NOT NULL) AS missed_sent`;
		const [totals, thanks] = await Promise.all([
			feedbackTotals(tx, event.id),
			tx.postEventEmail.findUnique({
				where: { eventId_kind: { eventId: event.id, kind: "thank_you" } },
				select: { askRating: true },
			}),
		]);
		return {
			recap: {
				video: event.recapVideoUrl !== null,
				album: event.recapAlbumUrl !== null,
			},
			feedback: {
				asking: thanks?.askRating ?? false,
				asked: totals.asked,
				answered: totals.answered,
				average: totals.average,
			},
			certificates: Number(row?.certificates ?? 0),
			scheduled: Number(row?.scheduled ?? 0),
			sent: Number(row?.sent ?? 0),
			issued: Number(row?.issued ?? 0),
			fixes: Number(row?.fixes ?? 0),
			checkedIn: Number(row?.checked_in ?? 0),
			notCheckedIn: Number(row?.not_checked_in ?? 0),
			thankYou: stateOf(row?.thank_you_state),
			thankYouSent: Number(row?.thank_you_sent ?? 0),
			missed: stateOf(row?.missed_state),
			missedSent: Number(row?.missed_sent ?? 0),
		} satisfies PostEventCounts;
	});

	return (
		<main>
			<h2 className={shell.srOnly}>Post Event</h2>
			<PostEventHub slug={event.slug} counts={counts} over={ended} />
		</main>
	);
}

function stateOf(state: string | null | undefined): EmailState {
	return state === "sent" || state === "scheduled" ? state : "off";
}
