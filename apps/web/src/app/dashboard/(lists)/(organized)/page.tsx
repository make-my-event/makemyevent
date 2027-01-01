import type { Metadata } from "next";
import type { MemberRole } from "@makemyevent/core";
import { asUser } from "@/lib/db";
import { env } from "@/lib/env";
import { imageUrl } from "@/lib/storage";
import { requireUser } from "@/lib/require-user";
import type { CurrentUser } from "@/lib/supabase/identity";
import styles from "../../dashboard.module.css";
import { claimInvites } from "../../claim-invites";
import { CreateEventButton } from "../../create-event-dialog";
import { emptyActionClass } from "../../empty-state";
import { OrganizedList } from "../../organized-list";
import {
	type OrganizedEvent,
	organizedHref,
	isPersonId,
	isWorkspace,
	parseHost,
	parsePhase,
	parseQuery,
} from "../../types";
import { ownWorkspaces } from "../../workspaces";

export const metadata: Metadata = {
	title: "Organized",
	robots: { index: false, follow: false },
};

type Props = {
	searchParams: Promise<{
		q?: string | string[];
		status?: string | string[];
		host?: string | string[];
	}>;
};

/** The events the active workspace runs. */
export default async function OrganizedPage({ searchParams }: Props) {
	// Gated here, not only in the layout: a layout is not rendered again when
	// someone moves between its pages, so it cannot be what keeps them out.
	const user = await requireUser(organizedHref("", null), "team");

	const params = await searchParams;
	const query = parseQuery(params.q);
	const phase = parsePhase(params.status);
	// Their own id is their own workspace, not someone else's.
	const named = parseHost(params.host);
	const workspaces = await asUser(user, (tx) => ownWorkspaces(tx, user));
	// An organization of theirs, or else the person who invited them.
	const org = workspaces.find(
		(space) => !space.personal && isWorkspace(space, named),
	);
	// Someone who invited them, by id; a slug that is not one of theirs
	// shows their own workspace.
	const host = org || named === user.id || !isPersonId(named) ? null : named;
	const scope: Scope = org
		? { org: org.id }
		: host
			? { host }
			: { personal: true };

	return (
		<main className={styles.main}>
			<h1 className={styles.srOnly}>
				{org
					? `Events of ${org.name}`
					: host
						? "Events you were invited to"
						: "Events you organize"}
			</h1>
			<OrganizedList
				events={await workspaceEvents(user, scope)}
				query={query}
				phase={phase}
				host={host ?? org?.handle ?? null}
				invited={Boolean(host)}
				now={new Date()}
				createAction={
					<CreateEventButton
						workspaces={workspaces}
						activeWorkspaceId={org?.id ?? "me"}
						label="Create your first event"
						className={emptyActionClass}
						icon={false}
					/>
				}
			/>
		</main>
	);
}

/** Whose events the list shows. */
type Scope = { personal: true } | { org: string } | { host: string };

/**
 * One workspace's events, drafts included. Personal: the events the person
 * hosts on their own. An organization: its events (row-level security shows
 * them to its owner, who hosts them). A host: that person's events this one
 * is on the team of, in any role. Read under their row-level security, found
 * through the (host_user_id, starts_at) index; newest first, which is the
 * order events without a date keep in the list.
 *
 * Registrations are the counts each ticket keeps, summed; never a COUNT(*).
 */
async function workspaceEvents(
	user: CurrentUser,
	scope: Scope,
): Promise<readonly OrganizedEvent[]> {
	const userId = user.id;
	const events = await asUser(user, async (tx) => {
		// Invitations sent to their email become memberships here, so an event
		// they were added to is in their list on their next visit.
		await claimInvites(tx, user);
		return tx.event.findMany({
			where:
				"org" in scope
					? { organizationId: scope.org }
					: "host" in scope
						? { hostUserId: scope.host, members: { some: { userId } } }
						: { hostUserId: userId, organizationId: null },
			orderBy: [{ createdAt: "desc" }, { id: "desc" }],
			select: {
				id: true,
				slug: true,
				title: true,
				venueName: true,
				format: true,
				startsAt: true,
				endsAt: true,
				timeZone: true,
				posterPath: true,
				status: true,
				hostUserId: true,
				parentId: true,
				ticketTypes: { select: { registeredCount: true } },
				members: { where: { userId }, select: { role: true }, take: 1 },
			},
		});
	});

	return events.map((event) => ({
		id: event.id,
		slug: event.slug,
		code: null,
		title: event.title,
		venue:
			event.format === "online"
				? "Online"
				: event.format === "hybrid" && event.venueName
					? `${event.venueName}, and online`
					: event.venueName,
		startsAt: event.startsAt?.toISOString() ?? null,
		endsAt: event.endsAt?.toISOString() ?? null,
		timeZone: event.timeZone,
		published: event.status !== "draft",
		status: event.status,
		registrations: Number(
			event.ticketTypes.reduce((sum, type) => sum + type.registeredCount, 0n),
		),
		role:
			event.hostUserId === userId
				? "owner"
				: ((event.members[0]?.role as MemberRole | undefined) ?? "volunteer"),
		coverUrl: event.posterPath
			? imageUrl(`${event.posterPath}-540.webp`)
			: null,
		publicUrl: `${env.appUrl}/event/${encodeURIComponent(event.slug)}`,
		parentId: event.parentId,
		subEvents: [],
	}));
}
