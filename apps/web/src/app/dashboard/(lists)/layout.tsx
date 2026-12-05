import { asUser } from "@/lib/db";
import { getCurrentUser } from "@/lib/supabase/identity";
import { claimInvites } from "../claim-invites";
import { DashboardToolbar } from "../dashboard-toolbar";
import { hostWorkspaces } from "../host-workspaces";
import { PendingSlot } from "../pending-nav";
import type { HostWorkspace, Workspace } from "../types";
import { ownWorkspaces } from "../workspaces";

/**
 * The event lists, Organized and Attending: the toolbar, then whichever list
 * is open. A route group, so the URLs stay /dashboard and
 * /dashboard/attending while one event's pages, beside them, get a sidebar
 * instead of this toolbar.
 *
 * The toolbar lives here rather than in each page so that it stays mounted
 * while someone moves between Organized and Attending — the view marker
 * slides on the same element instead of being drawn afresh — and so that
 * moving between them fetches only the list.
 */
export default async function ListsLayout({
	children,
}: {
	children: React.ReactNode;
}) {
	// For the workspace menu only. Each page gates itself, since this layout
	// is not rendered again on a move between them; cache() makes the second
	// call free on the first load.
	const user = await getCurrentUser();

	// Invitations are claimed here as well as on the list: the two render side
	// by side, and a host who has just invited them belongs in the menu on
	// this same visit. Claiming twice is harmless; the second finds nothing.
	const {
		workspaces,
		hosts,
	}: {
		workspaces: readonly Workspace[];
		hosts: readonly HostWorkspace[];
	} = user
		? await asUser(user, async (tx) => {
				await claimInvites(tx, user);
				return {
					workspaces: await ownWorkspaces(tx, user),
					hosts: await hostWorkspaces(tx, user.id),
				};
			})
		: { workspaces: [], hosts: [] };

	return (
		<>
			{user ? <DashboardToolbar workspaces={workspaces} hosts={hosts} /> : null}
			<PendingSlot level="lists">{children}</PendingSlot>
		</>
	);
}
