import "server-only";
import type { EventRole } from "@makemyevent/core";
import type { Tx } from "@makemyevent/db";

/** Someone who reaches an event through the organization hosting it. */
export type OrgTeamRow = {
	email: string;
	displayName: string;
	role: EventRole;
	userId: string | null;
};

/**
 * The organization's owner and team, for an event it hosts; empty for an
 * event with no organization, or for someone not on the event's team
 * (app.event_org_team, 20261212110000).
 */
export async function eventOrgTeam(
	tx: Tx,
	eventId: string,
): Promise<OrgTeamRow[]> {
	const rows = await tx.$queryRaw<
		{
			email: string;
			display_name: string;
			role: string;
			user_id: string | null;
		}[]
	>`SELECT * FROM app.event_org_team(${eventId}::uuid)`;
	return rows.flatMap((row) =>
		row.role === "owner" ||
		row.role === "admin" ||
		row.role === "organizer" ||
		row.role === "volunteer"
			? [
					{
						email: row.email,
						displayName: row.display_name,
						role: row.role,
						userId: row.user_id,
					},
				]
			: [],
	);
}
