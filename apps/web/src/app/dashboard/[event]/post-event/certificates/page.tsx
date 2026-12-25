import { recordId, SAMPLE_CERT_ID, SAMPLE_GUEST } from "@makemyevent/core";
import type { Metadata } from "next";
import {
	CERT_DESIGN_SELECT,
	certificateDates,
	certificateVenue,
	designOf,
	issuedOn,
	rulesOf,
} from "@/lib/certificates";
import {
	audience,
	audienceCounts,
	CHOICE_KINDS,
} from "@/lib/certificate-audience";
import {
	issueRows,
	issueStats,
	NO_STATS,
	nameFixRows,
} from "@/lib/certificate-report";
import { dueAt, eventOver } from "@/lib/after-event";
import { asUser } from "@/lib/db";
import { masterKey } from "@/lib/pass-token";
import { mediaBase, passQuestions } from "@/lib/pass";
import shell from "../../event-shell.module.css";
import { loadManagedEvent } from "../../load-event";
import { PostEventBackLink } from "../back-link";
import { CertificatesView } from "./certificates-view";

export const metadata: Metadata = {
	title: "Certificates",
	robots: { index: false, follow: false },
};

type Props = {
	params: Promise<{ event: string }>;
	searchParams: Promise<{ c?: string }>;
};

/**
 * Post Event's certificates: the ones the event sends its guests after it
 * ends. The list beside the one open, as Tickets. Its design opens in its
 * own editor (certificates/[certificate]/design). Post Event itself is the
 * overview of everything after an event (../page.tsx).
 */
export default async function CertificatesPage({
	params,
	searchParams,
}: Props) {
	const { event: slug } = await params;
	const { c } = await searchParams;
	const event = await loadManagedEvent(slug, "post-event");

	const data = await asUser(event.viewer, async (tx) => {
		const certificates = await tx.certificate.findMany({
			where: { eventId: event.id },
			orderBy: { createdAt: "asc" },
			select: {
				id: true,
				name: true,
				match: true,
				rules: true,
				sendMode: true,
				sendAt: true,
				followUp: true,
				firstSentAt: true,
				...CERT_DESIGN_SELECT,
			},
		});
		const rules = certificates.map(rulesOf);
		const tickets = await tx.ticketType.findMany({
			where: { eventId: event.id },
			orderBy: [{ position: "asc" }, { createdAt: "asc" }],
			select: { id: true, name: true },
		});
		const questions = (await passQuestions(tx, event.id)).flatMap((q) =>
			(CHOICE_KINDS as readonly string[]).includes(q.kind)
				? [
						{
							id: q.id,
							label: q.label,
							options:
								q.kind === "yes_no"
									? [
											{ id: "yes", label: "Yes" },
											{ id: "no", label: "No" },
										]
									: (q.settings.options ?? []),
						},
					]
				: [],
		);
		const pickedIds = [
			...new Set(
				rules.flatMap((r) =>
					r.rules.flatMap((x) =>
						x.type === "picked" ? x.registrationIds : [],
					),
				),
			),
		];
		const picked = pickedIds.length
			? await tx.registration.findMany({
					where: { eventId: event.id, id: { in: pickedIds } },
					select: { id: true, attendeeName: true, attendeeEmail: true },
				})
			: [];
		const counts = await audienceCounts(tx, event.id, rules);
		const openIndex = Math.max(
			0,
			certificates.findIndex((x) => x.id === c),
		);
		const openRules = rules[openIndex];
		const sample = openRules ? await audience(tx, event.id, openRules) : null;
		const stats = await issueStats(tx, event.id);
		const openRow = certificates[openIndex];
		const issues = openRow
			? {
					...(await issueRows(tx, event.id, openRow.id, masterKey())),
					fixes: await nameFixRows(tx, event.id, openRow.id),
				}
			: null;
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
		const [confirmed, checkedIn] = await Promise.all([
			tx.registration.count({
				where: { eventId: event.id, status: "confirmed" },
			}),
			tx.registration.count({
				where: {
					eventId: event.id,
					status: "confirmed",
					checkIns: { some: {} },
				},
			}),
		]);
		return {
			certificates,
			rules,
			tickets,
			questions,
			picked,
			counts,
			sample,
			place,
			confirmed,
			checkedIn,
			stats,
			issues: openRow && issues ? { id: openRow.id, ...issues } : null,
		};
	});
	const over = eventOver(event);

	const values = {
		guest_name: SAMPLE_GUEST.guest_name,
		team_name: "",
		ticket_name: "General",
		event_title: event.title,
		event_dates: certificateDates(event),
		venue: certificateVenue({ ...event, ...data.place }),
		hosted_by: data.place.organization?.name ?? data.place.host.displayName,
		certificate_id: SAMPLE_CERT_ID,
		issued_on: issuedOn(new Date(), event.timeZone),
		answers: {},
	};
	const open =
		c &&
		recordId.safeParse(c).success &&
		data.certificates.some((x) => x.id === c)
			? c
			: (data.certificates[0]?.id ?? null);

	return (
		<main>
			<PostEventBackLink slug={event.slug} />
			<h2 className={shell.srOnly}>Certificates</h2>
			<CertificatesView
				eventId={event.id}
				slug={event.slug}
				confirmed={data.confirmed}
				checkedIn={data.checkedIn}
				openId={open}
				mediaBase={mediaBase()}
				values={values}
				tickets={data.tickets}
				questions={data.questions}
				picked={data.picked.map((g) => ({
					id: g.id,
					name: g.attendeeName,
					email: g.attendeeEmail,
				}))}
				sample={open && data.sample ? { id: open, ...data.sample } : null}
				published={event.status === "published"}
				timeZone={event.timeZone ?? "UTC"}
				over={over?.toISOString() ?? null}
				issues={
					data.issues && data.issues.id === open
						? {
								rows: data.issues.rows,
								total: data.issues.total,
								fixes: data.issues.fixes,
								stats: data.stats.get(open) ?? NO_STATS,
							}
						: null
				}
				certificates={data.certificates.map((x, i) => ({
					id: x.id,
					name: x.name,
					design: designOf(x),
					rules: data.rules[i] ?? { match: "all", rules: [] },
					count: data.counts[i] ?? 0,
					sending: {
						mode:
							x.sendMode === "after_end" || x.sendMode === "at"
								? x.sendMode
								: null,
						sendAt: x.sendAt?.toISOString() ?? null,
						followUp: x.followUp,
						firstSentAt: x.firstSentAt?.toISOString() ?? null,
						due: dueAt(x, event)?.toISOString() ?? null,
						stats: data.stats.get(x.id) ?? NO_STATS,
					},
				}))}
			/>
		</main>
	);
}
