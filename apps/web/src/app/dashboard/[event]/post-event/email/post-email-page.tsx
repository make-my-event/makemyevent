import {
	POST_EMAIL_DEFAULTS,
	type PostEmailKind,
	postEmailContent,
	postEmailSubject,
	SAMPLE_GUEST,
} from "@makemyevent/core";
import Link from "next/link";
import { eventOver } from "@/lib/after-event";
import { certificateDates } from "@/lib/certificates";
import { asUser } from "@/lib/db";
import { audienceCount, sendReport } from "@/lib/post-event-audience";
import { imageUrl } from "@/lib/storage";
import styles from "../../../dashboard.module.css";
import shell from "../../event-shell.module.css";
import { loadManagedEvent } from "../../load-event";
import { PostEventBackLink } from "../back-link";
import type { EmailDraft } from "./email-editor";
import { EmailEditorLoader } from "./email-editor-loader";
import page from "./email-page.module.css";

const count = new Intl.NumberFormat("en-IN");

/** What each email's page says. */
const COPY: Record<
	PostEmailKind,
	{
		title: string;
		closedBody: string;
		nobody: string;
		goesTo: (n: string, one: boolean) => string;
		/** Said under the head, when there is something to say. */
		note: string | null;
	}
> = {
	thank_you: {
		title: "Thank-you email",
		closedBody:
			"The thank-you email goes to guests who were checked in, so it can be written and sent once the event is over.",
		nobody: "No one was checked in, so there's no one to thank.",
		goesTo: (n, one) =>
			`Goes to the ${n} ${one ? "guest who was" : "guests who were"} checked in.`,
		note: null,
	},
	missed: {
		title: "Sorry we missed you",
		closedBody:
			"This email goes to confirmed guests who weren't checked in, so it can be written and sent once the event is over.",
		nobody:
			"Every confirmed guest was checked in, so there's no one to send it to.",
		goesTo: (n, one) =>
			`Goes to the ${n} confirmed ${one ? "guest who wasn't" : "guests who weren't"} checked in.`,
		note: "Some guests may have come without being scanned. Check them in on Guests before sending, so they get the thank-you email instead.",
	},
};

/**
 * Post Event's thank-you email (to guests who were checked in) or sorry
 * email (to confirmed guests who weren't). Opens only once the event is
 * over (the user's rule: nothing after an event goes while it is on). Off
 * until the organizer sets when it goes; the ready-made words are there
 * from the start. The panel beside the email sends it, and once sent shows
 * who got it.
 */
export async function PostEmailPage({
	slug,
	kind,
}: {
	slug: string;
	kind: PostEmailKind;
}) {
	const copy = COPY[kind];
	const event = await loadManagedEvent(slug, "post-event");
	const over = eventOver(event);

	if (!over || over > new Date())
		return (
			<main>
				<PostEventBackLink slug={event.slug} />
				<h2 className={shell.srOnly}>{copy.title}</h2>
				<div className={styles.empty}>
					<p className={styles.emptyTitle}>Opens when the event ends</p>
					<p className={styles.emptyBody}>{copy.closedBody}</p>
				</div>
			</main>
		);

	const data = await asUser(event.viewer, async (tx) => {
		const [row, audience, [who]] = await Promise.all([
			tx.postEventEmail.findUnique({
				where: { eventId_kind: { eventId: event.id, kind } },
				select: {
					id: true,
					subject: true,
					content: true,
					sendAt: true,
					firstSentAt: true,
					askRating: true,
				},
			}),
			audienceCount(tx, event.id, kind),
			tx.$queryRaw<{ issuer: string | null }[]>`
				SELECT app.certificate_issuer(${event.id}::uuid) AS issuer`,
		]);
		const report =
			row?.firstSentAt != null ? await sendReport(tx, row.id) : null;
		return { row, audience, report, issuer: who?.issuer ?? "" };
	});

	const ready = POST_EMAIL_DEFAULTS[kind];
	// What was saved, read whole again: a row the rules no longer accept
	// opens with the ready-made words rather than failing the page.
	const subject = postEmailSubject.safeParse(data.row?.subject);
	const content = postEmailContent.safeParse(data.row?.content);
	const saved: EmailDraft =
		subject.success && content.success
			? { subject: subject.data, content: content.data }
			: ready;

	const sendAt = data.row?.sendAt ?? null;
	const sent = data.report;
	const state = sent ? "Sent" : sendAt ? "Scheduled" : "Off";
	const line = sent
		? `Sent to ${count.format(sent.sent)} ${sent.sent === 1 ? "guest" : "guests"}.`
		: data.audience === 0
			? copy.nobody
			: copy.goesTo(count.format(data.audience), data.audience === 1);

	return (
		<main>
			<PostEventBackLink slug={event.slug} />
			<header className={page.head}>
				<h2 className={page.title}>{copy.title}</h2>
				<p className={page.status}>
					<span className={page.state}>{state}</span>
					{line}
				</p>
			</header>
			{copy.note && !sent ? (
				<p className={page.note}>
					{copy.note}{" "}
					<Link href={`/dashboard/${encodeURIComponent(event.slug)}/guests`}>
						Open Guests
					</Link>
				</p>
			) : null}
			<EmailEditorLoader
				eventId={event.id}
				kind={kind}
				saved={saved}
				defaults={ready}
				eventTitle={event.title}
				logoUrl={event.logoPath ? imageUrl(`${event.logoPath}-256.webp`) : null}
				from={data.issuer || event.title}
				sample={{
					guest_name: SAMPLE_GUEST.guest_name,
					event_title: event.title,
					event_date: certificateDates(event),
					hosted_by: data.issuer,
				}}
				askRating={kind === "thank_you" ? (data.row?.askRating ?? false) : null}
				recapLinks={
					kind === "thank_you"
						? [
								event.recapAlbumUrl
									? { label: "See the photos", url: event.recapAlbumUrl }
									: null,
								event.recapVideoUrl
									? { label: "Watch the recap", url: event.recapVideoUrl }
									: null,
							].filter((link) => link !== null)
						: []
				}
				sending={{
					sendAt: sendAt?.toISOString() ?? null,
					firstSentAt: data.row?.firstSentAt?.toISOString() ?? null,
					audience: data.audience,
					report: sent,
					timeZone: event.timeZone ?? "UTC",
					saved: data.row !== null,
					published: event.status === "published",
				}}
			/>
		</main>
	);
}
