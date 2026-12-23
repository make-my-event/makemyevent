import {
	answerText,
	type CertValues,
	recordId,
	SAMPLE_CERT_ID,
	SAMPLE_GUEST,
} from "@makemyevent/core";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import {
	CERT_DESIGN_SELECT,
	certificateDates,
	certificateVenue,
	designOf,
	issuedOn,
} from "@/lib/certificates";
import { asUser } from "@/lib/db";
import { mediaBase, passQuestions } from "@/lib/pass";
import shell from "../../../../event-shell.module.css";
import { loadManagedEvent } from "../../../../load-event";
import { CertificateEditor, type PreviewGuest } from "./certificate-editor";

export const metadata: Metadata = {
	title: "Certificate design",
	robots: { index: false, follow: false },
};

type Props = { params: Promise<{ event: string; certificate: string }> };

/** How many guests the preview offers: enough to find a long name. */
const PREVIEW_GUESTS = 200;

/**
 * One certificate's design: the organizer's upload, and what is placed on
 * it. Shown with the event's own details and a real guest's, so the worst
 * case (the longest name) is seen before anything is sent.
 */
export default async function CertificateDesignPage({ params }: Props) {
	const { event: slug, certificate: id } = await params;
	if (!recordId.safeParse(id).success) notFound();
	const event = await loadManagedEvent(slug, "post-event");

	const data = await asUser(event.viewer, async (tx) => {
		const certificate = await tx.certificate.findFirst({
			where: { id, eventId: event.id },
			select: { id: true, name: true, ...CERT_DESIGN_SELECT },
		});
		if (!certificate) return null;
		const place = await tx.event.findUniqueOrThrow({
			where: { id: event.id },
			select: {
				format: true,
				venueName: true,
				venueAddress: true,
				host: { select: { displayName: true } },
				organization: { select: { name: true } },
			},
		});
		const questions = await passQuestions(tx, event.id);
		const guests = await tx.registration.findMany({
			where: { eventId: event.id, status: "confirmed" },
			orderBy: { attendeeName: "asc" },
			take: PREVIEW_GUESTS,
			select: {
				id: true,
				attendeeName: true,
				teamName: true,
				ticketType: { select: { name: true } },
				answers: {
					where: { fieldId: { in: questions.map((q) => q.id) } },
					select: { fieldId: true, value: true, otherText: true },
				},
			},
		});
		return { certificate, place, questions, guests };
	});
	if (!data) notFound();

	const base = {
		event_title: event.title,
		event_dates: certificateDates(event),
		venue: certificateVenue({ ...event, ...data.place }),
		hosted_by: data.place.organization?.name ?? data.place.host.displayName,
		certificate_id: SAMPLE_CERT_ID,
		issued_on: issuedOn(new Date(), event.timeZone),
	};
	const byId = new Map(data.questions.map((q) => [q.id, q]));
	const guests: PreviewGuest[] = data.guests.map((g) => ({
		id: g.id,
		name: g.attendeeName,
		values: {
			...base,
			guest_name: g.attendeeName,
			team_name: g.teamName ?? "",
			ticket_name: g.ticketType.name,
			answers: Object.fromEntries(
				g.answers.flatMap((a) => {
					const field = byId.get(a.fieldId);
					return field
						? [[a.fieldId, answerText(field, a.value as never, a.otherText)]]
						: [];
				}),
			),
		},
	}));
	const sample: CertValues = {
		...base,
		guest_name: SAMPLE_GUEST.guest_name,
		team_name: "Team name",
		ticket_name: "General",
		answers: Object.fromEntries(
			data.questions.map((q) => [q.id, `${q.label} answer`]),
		),
	};

	return (
		<main>
			<h2 className={shell.srOnly}>Certificate design</h2>
			<CertificateEditor
				eventId={event.id}
				certificateId={data.certificate.id}
				name={data.certificate.name}
				backHref={`/dashboard/${encodeURIComponent(event.slug)}/post-event/certificates?c=${data.certificate.id}`}
				saved={designOf(data.certificate)}
				mediaBase={mediaBase()}
				sample={sample}
				guests={guests}
				questions={data.questions.map((q) => ({ id: q.id, label: q.label }))}
			/>
		</main>
	);
}
