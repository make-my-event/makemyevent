import { groupModeOf } from "@makemyevent/core";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { asUser } from "@/lib/db";
import shell from "../../event-shell.module.css";
import { loadManagedEvent } from "../../load-event";
import { type GroupBoard, Groups } from "./groups";

export const metadata: Metadata = {
	title: "Groups",
	robots: { index: false, follow: false },
};

type Props = { params: Promise<{ event: string }> };

/** Names listed on a group's card; the rest are counted. */
const MEMBERS_SHOWN = 60;

/**
 * Group Guests: the setup (on or off, how many, names, when to place) and
 * who is in which group. For those who manage the event, as the blocklist
 * is; the database places guests and holds every rule.
 */
export default async function GroupsPage({ params }: Props) {
	const { event: slug } = await params;
	const event = await loadManagedEvent(slug, "guests");
	if (event.role === "volunteer") notFound();

	const board = await asUser(event.viewer, async (tx) => {
		const setting = await tx.event.findUnique({
			where: { id: event.id },
			select: { groupsEnabled: true, groupMode: true },
		});
		const groups = await tx.$queryRaw<
			{ id: string; position: number; name: string | null; size: bigint }[]
		>`
			SELECT g.id, g.position, g.name, count(r.id) AS size
			  FROM event_groups g
			  LEFT JOIN registrations r ON r.group_id = g.id
			 WHERE g.event_id = ${event.id}::uuid
			 GROUP BY g.id
			 ORDER BY g.position`;
		const members = await tx.$queryRaw<
			{
				id: string;
				group_id: string;
				name: string;
				team: string | null;
				pinned: boolean;
			}[]
		>`
			SELECT id, group_id, name, team, pinned FROM (
				SELECT r.id, r.group_id, r.attendee_name AS name, r.team_name AS team,
				       r.group_pinned AS pinned,
				       row_number() OVER (PARTITION BY r.group_id
				         ORDER BY lower(r.attendee_name), r.id) AS n
				  FROM registrations r
				  JOIN event_groups g ON g.id = r.group_id
				 WHERE g.event_id = ${event.id}::uuid
			) x
			 WHERE n <= ${MEMBERS_SHOWN}
			 ORDER BY n`;
		// Confirmed and in no group: waiting to check in, or taken out by hand.
		const [rest] = await tx.$queryRaw<
			{ not_in: bigint; kept_out: bigint; waiting: bigint }[]
		>`
			SELECT
			  count(*) FILTER (WHERE NOT r.group_pinned AND NOT EXISTS (
			    SELECT 1 FROM check_ins c WHERE c.registration_id = r.id)) AS not_in,
			  count(*) FILTER (WHERE r.group_pinned) AS kept_out,
			  count(*) FILTER (WHERE NOT r.group_pinned) AS waiting
			  FROM registrations r
			 WHERE r.event_id = ${event.id}::uuid AND r.status = 'confirmed'
			   AND r.group_id IS NULL`;
		return { setting, groups, members, rest };
	});
	if (!board.setting) notFound();

	const data: GroupBoard = {
		enabled: board.setting.groupsEnabled,
		mode: groupModeOf(board.setting.groupMode),
		groups: board.groups.map((group) => ({
			id: group.id,
			position: group.position,
			name: group.name,
			size: Number(group.size),
			members: board.members
				.filter((member) => member.group_id === group.id)
				.map((member) => ({
					id: member.id,
					name: member.name,
					team: member.team,
					pinned: member.pinned,
				})),
		})),
		notCheckedIn: Number(board.rest?.not_in ?? 0),
		keptOut: Number(board.rest?.kept_out ?? 0),
		waiting: Number(board.rest?.waiting ?? 0),
	};

	return (
		<main>
			<h2 className={shell.srOnly}>Groups</h2>
			<Groups
				eventId={event.id}
				board={data}
				guestsHref={`/dashboard/${encodeURIComponent(event.slug)}/guests`}
			/>
		</main>
	);
}
