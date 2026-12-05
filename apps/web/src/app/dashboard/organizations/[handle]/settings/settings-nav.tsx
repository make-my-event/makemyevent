"use client";

import { type EventRole as OrgRole, managesTeam } from "@makemyevent/core";
import Link from "next/link";
import { useSelectedLayoutSegment } from "next/navigation";
import styles from "./settings.module.css";

type Section = {
	segment: string | null;
	label: string;
	/** Built; the rest are named, marked Soon, and lead nowhere. */
	ready: boolean;
	/** Only the owner and admins see it. */
	managers: boolean;
};

/**
 * The settings sections, in the order the owner will need them. The owner
 * and admins see them all; organizers and volunteers see the team and
 * Danger zone (to leave).
 */
const SECTIONS: Section[] = [
	{ segment: null, label: "Profile", ready: true, managers: true },
	{ segment: "team", label: "Team members", ready: true, managers: false },
	{
		segment: "payouts",
		label: "Finance and payouts",
		ready: false,
		managers: true,
	},
	{
		segment: "billing",
		label: "Bank and billing",
		ready: false,
		managers: true,
	},
	{ segment: "analytics", label: "Analytics", ready: false, managers: true },
	{ segment: "danger", label: "Danger zone", ready: true, managers: false },
];

/**
 * `orgRole` is null while it is read: every section is drawn, none a link yet,
 * so the column holds its place.
 */
export function SettingsNav({
	handle,
	orgRole: role,
}: {
	handle: string;
	orgRole: OrgRole | null;
}) {
	const current = useSelectedLayoutSegment();
	const base = `/dashboard/organizations/${encodeURIComponent(handle)}/settings`;
	const shown = SECTIONS.filter(
		(section) => role === null || !section.managers || managesTeam(role),
	);
	return (
		<nav
			className={styles.nav}
			aria-label="Settings"
			aria-busy={role === null || undefined}
		>
			<ul className={styles.navList}>
				{shown.map(({ segment, label, ready }) => (
					<li key={label}>
						{ready && role !== null ? (
							<Link
								className={styles.navItem}
								href={segment ? `${base}/${segment}` : base}
								aria-current={segment === current ? "page" : undefined}
							>
								{label}
							</Link>
						) : (
							<span className={styles.navItem} aria-disabled="true">
								{label}
								{ready ? null : <span className={styles.soonTag}>Soon</span>}
							</span>
						)}
					</li>
				))}
			</ul>
		</nav>
	);
}
