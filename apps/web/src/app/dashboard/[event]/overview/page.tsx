import { type MemberRole, managesTeam } from "@makemyevent/core";
import type { Metadata } from "next";
import { settingsPath } from "@/app/dashboard/organizations/[handle]/load-org";
import { eventOver } from "@/lib/after-event";
import { lastMailFailure } from "@/lib/event-email";
import { asUser } from "@/lib/db";
import { audienceCount } from "@/lib/post-event-audience";
import { env } from "@/lib/env";
import styles from "../event-shell.module.css";
import { choiceSplit } from "../choice-split";
import { checkInDay } from "../check-in-day";
import { doorCountFor } from "../scan-qr/door-count";
import { glanceFor, registeredTotal } from "../glance-for";
import { loadManagedEvent } from "../load-event";
import { GlanceCard } from "./glance";
import {
	RECENT_LIMIT,
	type RecentRegistration,
	RecentRegistrationsCard,
} from "./recent-registrations";
import { DeleteCard } from "./delete-card";
import { MailSenderCard } from "./mail-sender-card";
import { ShareCard } from "./share-card";
import { eventOrgTeam, type OrgTeamRow } from "./org-team";
import { TeamCard, type TeamMember } from "./team-card";
import { ThankYouNudge } from "./thank-you-nudge";
import { LiveRefresh } from "@/components/live-refresh";
import { WatchRegistrations } from "./watch-registrations";

export const metadata: Metadata = {
	title: "Overview",
	robots: { index: false, follow: false },
};

type Props = { params: Promise<{ event: string }> };

/** An event's Overview: the first section in its sidebar. */
export default async function EventOverviewPage({ params }: Props) {
	const { event: slug } = await params;
	// Checks sign-in and that the event is theirs, in one query, shared with
	// the event header.
	const event = await loadManagedEvent(slug, "overview");

	// The newest confirmed registrations, read through the host's row-level
	// security on the (event_id, created_at DESC, id DESC) index: an index
	// scan that stops at RECENT_LIMIT rows, however many there are.
	//
	// The team in the same transaction: the owner (the host's own row, which
	// row-level security lets a teammate read) and every member, oldest first.
	const over = eventOver(event);
	// Only those who manage the event reach Post Event.
	const nudgeable =
		event.role !== "volunteer" && over !== null && over <= new Date();
	const { recent, team, split, inside, orgTeam, orgAccess, toThank, sender } =
		await asUser(event.viewer, async (tx) => {
			const recent = await tx.registration.findMany({
				where: { eventId: event.id, status: "confirmed" },
				orderBy: [{ createdAt: "desc" }, { id: "desc" }],
				take: RECENT_LIMIT,
				select: {
					id: true,
					attendeeName: true,
					attendeeEmail: true,
					ticketTypeId: true,
					createdAt: true,
				},
			});
			const team = await tx.event.findUniqueOrThrow({
				where: { id: event.id },
				select: {
					host: { select: { id: true, displayName: true, email: true } },
					organization: { select: { id: true, name: true, handle: true } },
					members: {
						orderBy: [{ createdAt: "asc" }, { id: "asc" }],
						select: {
							id: true,
							displayName: true,
							email: true,
							role: true,
							userId: true,
						},
					},
				},
			});
			// One ticket: the Summary splits by the form's choice question.
			// With check-out scan on: who is inside now, from the door's own
			// shared count (a few seconds old at most).
			const day = await checkInDay(tx, event.id);
			const inside =
				day.ok && day.checkout
					? (await doorCountFor(tx, event.id, day.dayId, true)).inside
					: null;
			const split =
				event.ticketTypes.length === 1
					? await choiceSplit(tx, event.id, registeredTotal(event))
					: null;
			// Those who reach it through its organization, and whether the
			// viewer may open that organization's team page.
			const orgTeam = await eventOrgTeam(tx, event.id);
			const orgAccess = team.organization
				? ((
						await tx.$queryRaw<{ role: string | null }[]>`
							SELECT app.org_access(${team.organization.id}::uuid) AS role
						`
					)[0]?.role ?? null)
				: null;
			// Whom the thank-you email would go to, while it is still off and
			// has never gone; 0 hides the reminder.
			let toThank = 0;
			if (nudgeable) {
				const mail = await tx.postEventEmail.findUnique({
					where: { eventId_kind: { eventId: event.id, kind: "thank_you" } },
					select: { sendAt: true, firstSentAt: true },
				});
				if (!mail?.sendAt && !mail?.firstSentAt)
					toThank = await audienceCount(tx, event.id, "thank_you");
			}
			// Where its guest emails come from, for the mail line under Share:
			// an organization's event, and not for volunteers.
			const sender =
				team.organization && event.role !== "volunteer"
					? ((
							await tx.$queryRaw<
								{ from_address: string | null; can_manage: boolean }[]
							>`
								SELECT from_address, can_manage
								FROM app.event_mail_sender(${event.id}::uuid)
							`
						)[0] ?? null)
					: null;
			return {
				recent,
				team,
				split,
				inside,
				orgTeam,
				orgAccess,
				toThank,
				sender,
			};
		});
	const own: TeamMember[] = [
		{
			id: null,
			name: team.host.displayName,
			email: team.host.email,
			role: "owner",
			joined: true,
			// The host; an organization's owner is "owner" here too.
			you: team.host.id === event.viewer.id,
		},
		...team.members.map((member) => ({
			id: member.id,
			// Their own name once they join; their email until then.
			name: member.userId !== null ? member.displayName : member.email,
			email: member.email,
			role: member.role as MemberRole,
			joined: member.userId !== null,
			you: member.userId === event.viewer.id,
			userId: member.userId,
		})),
	];
	const members = withOrgTeam(
		own,
		team.host.id,
		event.viewer.id,
		orgTeam,
		team.organization,
		orgAccess !== null,
	);

	// A failed send, shown 7 days, to those who can fix the settings.
	const mailFailure =
		sender?.from_address && sender.can_manage && team.organization
			? await lastMailFailure(team.organization.id)
			: null;

	const now = new Date();
	// Anything but a draft has a public page, cancelled and completed ones too.
	const published = event.status !== "draft";
	const glance = glanceFor(event, recent[0]?.createdAt ?? null, now, split);

	const typeById = new Map(glance.types.map((type) => [type.id, type]));
	const rows: RecentRegistration[] = recent.map((registration) => {
		const type = typeById.get(registration.ticketTypeId);
		return {
			id: registration.id,
			name: registration.attendeeName,
			email: registration.attendeeEmail,
			ticketName: type?.name ?? "Ticket",
			tone: type?.tone ?? "rest",
			at: registration.createdAt,
		};
	});

	return (
		<main>
			<h2 className={styles.srOnly}>Overview</h2>
			{/* New registrations and check-ins appear on their own. */}
			<LiveRefresh />
			{/* Someone new: the page refreshes within seconds of them. */}
			<WatchRegistrations eventId={event.id} newestId={recent[0]?.id ?? null} />
			{toThank > 0 ? (
				<ThankYouNudge slug={event.slug} guests={toThank} />
			) : null}
			<GlanceCard
				glance={glance}
				timeZone={event.timeZone}
				limitHref={
					event.role === "volunteer"
						? undefined
						: `/dashboard/${encodeURIComponent(event.slug)}/edit#capacity`
				}
				inside={inside}
			/>
			<ShareCard
				url={`${env.appUrl}/event/${encodeURIComponent(event.slug)}`}
				title={event.title}
				published={published}
			/>
			{sender && team.organization ? (
				<MailSenderCard
					orgName={team.organization.name}
					emailHref={settingsPath(team.organization.handle, "email")}
					fromAddress={sender.from_address}
					canManage={sender.can_manage}
					failedAt={mailFailure?.at ?? null}
				/>
			) : null}
			<RecentRegistrationsCard
				rows={rows}
				total={glance.registered}
				guestsHref={`/dashboard/${encodeURIComponent(event.slug)}/guests`}
				timeZone={event.timeZone}
				now={now}
			/>
			<TeamCard
				eventId={event.id}
				slug={event.slug}
				members={members}
				canManage={managesTeam(event.role)}
				twoStepHref={event.twoStepHref}
			/>
			{/* The owner only, as on the events list; the database agrees. */}
			{event.role === "owner" ? (
				<DeleteCard
					eventId={event.id}
					slug={event.slug}
					title={event.title}
					guests={glance.registered}
					state={
						event.status === "draft"
							? "draft"
							: event.status === "completed" ||
									event.status === "cancelled" ||
									(over !== null && over <= now)
								? "over"
								: "live"
					}
				/>
			) : null}
		</main>
	);
}

const RANK = { owner: 4, admin: 3, organizer: 2, volunteer: 1 } as const;

/**
 * The event's own team, with the people who reach it through its
 * organization. Someone on both is one row, the event's (it can be
 * changed here), noting the organization role; someone only in the
 * organization is a read-only row "via" it, managed in its settings. The
 * host is the owner whatever else they are.
 */
function withOrgTeam(
	own: (TeamMember & { userId?: string | null })[],
	hostUserId: string,
	viewerId: string,
	orgTeam: OrgTeamRow[],
	org: { name: string; handle: string } | null,
	viewerInOrg: boolean,
): TeamMember[] {
	if (!org) return own;
	const href = viewerInOrg
		? `/dashboard/organizations/${encodeURIComponent(org.handle)}#team`
		: `/${encodeURIComponent(org.handle)}`;
	const rows = own.map((member) => ({ ...member }));
	const extra: TeamMember[] = [];
	for (const person of orgTeam) {
		if (person.userId === hostUserId) continue;
		const via = { name: org.name, href, role: person.role };
		const same = rows.find(
			(member) =>
				member.id !== null &&
				((person.userId !== null && member.userId === person.userId) ||
					member.email === person.email),
		);
		if (same) {
			same.via = via;
			continue;
		}
		extra.push({
			id: null,
			name: person.displayName,
			email: person.email,
			role: person.role,
			joined: person.userId !== null,
			you: person.userId === viewerId,
			via,
		});
	}
	extra.sort(
		(a, b) => RANK[b.role] - RANK[a.role] || a.name.localeCompare(b.name),
	);
	return [...rows.map(({ userId: _userId, ...member }) => member), ...extra];
}
