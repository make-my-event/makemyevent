"use client";

import { type EventRole as OrgRole, managesTeam } from "@makemyevent/core";
import { useSelectedLayoutSegment } from "next/navigation";
import { SidePanel, type SidePanelItem } from "../../[event]/side-panel";
import {
	AnalyticsIcon,
	DangerIcon,
	EmailIcon,
	FinanceIcon,
	OverviewIcon,
} from "../../[event]/sidebar-icons";
import { placeOf, usePendingNav } from "../../pending-nav-context";

type Section = {
	segment: string | null;
	label: string;
	Icon: SidePanelItem["Icon"];
	/** Built; the rest are named, marked Soon, and lead nowhere. */
	ready: boolean;
	/** Only the owner and admins see it. */
	managers: boolean;
};

/**
 * The settings sections, in the order the owner will need them. The owner
 * and admins see them all; organizers and volunteers see Overview (the
 * profile and the team) and Danger zone (to leave).
 */
const SECTIONS: Section[] = [
	{
		segment: null,
		label: "Overview",
		Icon: OverviewIcon,
		ready: true,
		managers: false,
	},
	{
		segment: "finance",
		label: "Finance",
		Icon: FinanceIcon,
		ready: true,
		managers: true,
	},
	{
		segment: "email",
		label: "Email",
		Icon: EmailIcon,
		ready: true,
		managers: true,
	},
	{
		segment: "analytics",
		label: "Analytics",
		Icon: AnalyticsIcon,
		ready: false,
		managers: true,
	},
	{
		segment: "danger",
		label: "Danger zone",
		Icon: DangerIcon,
		ready: true,
		managers: false,
	},
];

/**
 * An organization's side panel: the event dashboard's own (SidePanel), with
 * the organization's sections. `orgRole` is null while it is read: every
 * section is drawn, none a link yet, so the panel holds its place. One not
 * built yet is drawn, tagged Soon, and leads nowhere.
 */
export function SettingsNav({
	handle,
	orgRole: role,
	defaultExpanded,
}: {
	handle: string;
	orgRole: OrgRole | null;
	defaultExpanded: boolean;
}) {
	const segment = useSelectedLayoutSegment();
	// A section pressed is the chosen one at once, while its page loads.
	const { target } = usePendingNav();
	const going = target ? placeOf(target.pathname) : null;
	const current =
		going?.area === "org" && going.handle === handle
			? going.section
			: (segment ?? "");

	const base = `/dashboard/organizations/${encodeURIComponent(handle)}`;
	const items: SidePanelItem[] = SECTIONS.filter(
		(section) => role === null || !section.managers || managesTeam(role),
	).map(({ segment: path, label, Icon, ready }) => ({
		key: path ?? "",
		href: path ? `${base}/${path}` : base,
		label,
		Icon,
		soon: !ready,
		inert: !ready || role === null,
	}));

	return (
		<SidePanel
			label="Organization"
			items={items}
			current={current}
			defaultExpanded={defaultExpanded}
		/>
	);
}
