import "server-only";
import type { Tx } from "@makemyevent/db";
import { type HostWorkspace, organizedHref } from "./types";

/**
 * The people who have this person on the team of one of their events, in
 * any role: one workspace each, holding just those events. Read under the
 * person's row-level security, which lets a member see the event and its
 * host's name; found through event_members(user_id).
 */
export async function hostWorkspaces(
	tx: Tx,
	userId: string,
): Promise<HostWorkspace[]> {
	const rows = await tx.event.findMany({
		where: { hostUserId: { not: userId }, members: { some: { userId } } },
		distinct: ["hostUserId"],
		select: { host: { select: { id: true, displayName: true } } },
	});
	return rows
		.map(({ host }) => ({
			id: host.id,
			name: host.displayName,
			href: organizedHref("", null, host.id),
		}))
		.sort((a, b) => a.name.localeCompare(b.name));
}
