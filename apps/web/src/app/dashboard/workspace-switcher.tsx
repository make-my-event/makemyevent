"use client";

import { ChevronDownIcon } from "@/components/icons";
import Link from "next/link";
import { useSearchParams, useSelectedLayoutSegment } from "next/navigation";
import { useId } from "react";
import {
	type HostWorkspace,
	parseHost,
	viewFromSegment,
	type Workspace,
} from "./types";
import styles from "./toolbar.module.css";
import { useDisclosure } from "@/components/use-disclosure";

/**
 * The first control in the toolbar: whose events are on screen, and the way
 * to the others.
 *
 * A disclosure, not a `role="menu"` — the same reasoning as the header's two
 * panels, which is why it borrows their hook rather than growing a third copy
 * of Escape, outside-press and focus-out.
 *
 * The rows are links. Each workspace is a URL, so one can be opened in a new
 * tab and reloaded. The panel itself needs script to open.
 */
export function WorkspaceSwitcher({
	workspaces,
	hosts,
}: {
	workspaces: readonly Workspace[];
	hosts: readonly HostWorkspace[];
}) {
	const panelId = useId();
	const { open, setOpen, wrapRef, buttonRef } = useDisclosure();
	// Read from the URL, like the view tabs: the layout that renders this is
	// not rendered again when ?host= changes. Attending is always personal.
	const organized = viewFromSegment(useSelectedLayoutSegment()) === "organized";
	const named = parseHost(useSearchParams().get("host"));
	const hostId = organized ? named : null;
	const host = hostId
		? (workspaces.find((space) => space.id === hostId) ??
			hosts.find((space) => space.id === hostId))
		: undefined;
	const own = workspaces[0];
	const activeId = host?.id ?? own?.id;
	const activeName = host ? host.name : own?.personal ? "Personal" : own?.name;
	// Only an organization this person owns has settings to open.
	const settingsHref =
		host && "settingsHref" in host ? host.settingsHref : undefined;

	return (
		<div className={styles.switcher} ref={wrapRef}>
			<button
				type="button"
				ref={buttonRef}
				className={styles.chip}
				aria-expanded={open}
				aria-controls={panelId}
				onClick={() => setOpen((value) => !value)}
			>
				<span className={styles.dot} aria-hidden="true" />
				<span className={styles.srOnly}>Workspace:</span>
				<span className={styles.chipName}>{activeName ?? "Personal"}</span>
				<ChevronDownIcon className={styles.chevron} />
			</button>

			<div className={styles.panel} id={panelId} hidden={!open}>
				<p className={styles.panelLabel}>Workspaces</p>

				{workspaces.map((space) => {
					const current = space.id === activeId;
					return (
						<Link
							key={space.id}
							className={styles.panelItem}
							href={space.href}
							aria-current={current ? "true" : undefined}
							onClick={() => setOpen(false)}
						>
							<span className={styles.panelItemName}>
								{space.personal ? "Personal" : space.name}
							</span>
							{current ? <Tick /> : null}
						</Link>
					);
				})}

				{hosts.length > 0 ? (
					<>
						<p className={styles.panelLabel}>Invited to</p>
						{hosts.map((space) => {
							const current = space.id === activeId;
							return (
								<Link
									key={space.id}
									className={styles.panelItem}
									href={space.href}
									aria-current={current ? "true" : undefined}
									onClick={() => setOpen(false)}
								>
									<span className={styles.panelItemName}>{space.name}</span>
									{current ? <Tick /> : null}
								</Link>
							);
						})}
					</>
				) : null}

				{/* An organization is a host with its own name and public page. */}
				<div className={styles.panelAdd}>
					{settingsHref ? (
						<Link
							className={styles.panelItem}
							href={settingsHref}
							onClick={() => setOpen(false)}
						>
							Organization settings
						</Link>
					) : null}
					<Link
						className={styles.panelItem}
						href="/dashboard/organizations/new"
						onClick={() => setOpen(false)}
					>
						Create an organization
					</Link>
				</div>
			</div>
		</div>
	);
}

function Tick() {
	return (
		<svg
			className={styles.tick}
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<path d="m20 6-11 11-5-5" />
		</svg>
	);
}
