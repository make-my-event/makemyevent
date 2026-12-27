"use client";

import Link from "next/link";
import { useSearchParams, useSelectedLayoutSegment } from "next/navigation";
import ui from "@/components/ui/ui.module.css";
import styles from "./toolbar.module.css";
import {
	isWorkspace,
	parseHost,
	viewFromSegment,
	type Workspace,
} from "./types";

/**
 * The gear after the view tabs: the settings of the organization chosen in
 * the workspace menu, so with several organizations it is always the one on
 * screen. Personal and the people who invited them have none, so there it
 * is not shown, with its divider. Read from the URL, like the switcher.
 */
export function WorkspaceSettings({
	workspaces,
}: {
	workspaces: readonly Workspace[];
}) {
	const organized = viewFromSegment(useSelectedLayoutSegment()) === "organized";
	const host = parseHost(useSearchParams().get("host"));
	const named = organized ? host : null;
	const org = workspaces.find(
		(space) => !space.personal && isWorkspace(space, named),
	);
	if (!org?.settingsHref) return null;
	return (
		<>
			<span className={styles.divider} aria-hidden="true" />
			<Link
				className={`${ui.iconButton} ${ui.iconQuiet} ${ui.iconLarge} ${ui.tipEnd} ${ui.tipBelow}`}
				href={org.settingsHref}
				aria-label={`${org.name} settings`}
			>
				<span className={ui.tip} aria-hidden="true">
					Settings
				</span>
				<svg
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					strokeWidth="1.75"
					strokeLinecap="round"
					strokeLinejoin="round"
					aria-hidden="true"
				>
					<circle cx="12" cy="12" r="3" />
					<path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1.08-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
				</svg>
			</Link>
		</>
	);
}
