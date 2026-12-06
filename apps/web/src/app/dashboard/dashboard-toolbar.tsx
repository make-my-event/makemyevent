import { CreateEventButton } from "./create-event-dialog";
import { DashboardSearch } from "./dashboard-search";
import type { HostWorkspace, Workspace } from "./types";
import styles from "./toolbar.module.css";
import { ViewTabs } from "./view-tabs";
import { WorkspaceSettings } from "./workspace-settings";
import { WorkspaceSwitcher } from "./workspace-switcher";

/**
 * The dashboard's own control row:
 *
 *   ( ● Workspace ⌄ ┊ Organized | Attending ┊ ⚙ )   [ search ]  [+ Create Event ]
 *
 * The gear is the chosen organization's settings, shown only for one.
 *
 * A server component, rendered once by the dashboard layout and kept mounted
 * across moves between the two lists. Its client parts read the open list and
 * the search from the URL, not from props, since a layout's props do not
 * change on those moves. The view links and the search work without script;
 * the workspace panel needs it to open. Create Event is a link to /events/new
 * that opens its popup instead once script has loaded.
 */
export function DashboardToolbar({
	workspaces,
	hosts,
}: {
	workspaces: readonly Workspace[];
	hosts: readonly HostWorkspace[];
}) {
	return (
		<div className={styles.toolbar}>
			<div className={styles.group}>
				<WorkspaceSwitcher workspaces={workspaces} hosts={hosts} />

				<span className={styles.divider} aria-hidden="true" />

				<ViewTabs />

				<WorkspaceSettings workspaces={workspaces} />
			</div>

			<DashboardSearch />

			{/* In the workspace on screen when it is theirs to create in (one of
			    their organizations); otherwise in Personal. */}
			<CreateEventButton workspaces={workspaces} activeWorkspaceId="me" />
		</div>
	);
}
