"use client";

import { useSelectedLayoutSegment } from "next/navigation";
import type { EventRole } from "@makemyevent/core";
import { placeOf, usePendingNav } from "../pending-nav-context";
import {
	FINANCE_SECTION,
	opensSection,
	SECTION_LABELS,
	SUB_EVENTS_SECTION,
} from "./sections";
import { SidePanel } from "./side-panel";
import {
	CfpIcon,
	EventPageIcon,
	FinanceIcon,
	FormIcon,
	GoodiesIcon,
	GuestsIcon,
	OverviewIcon,
	PartnersIcon,
	PostEventIcon,
	ScanIcon,
	ScheduleIcon,
	SubEventsIcon,
	TicketsIcon,
} from "./sidebar-icons";

/**
 * Each section of an event's dashboard, at /dashboard/{event}/{segment}. The
 * segment is the section's name in plain words, so an address reads as what
 * it opens. The event page itself is edited at /edit, where a new event
 * lands straight from the Create Event popup.
 */
const SECTIONS = [
	{
		segment: "overview",
		label: SECTION_LABELS.overview ?? "",
		Icon: OverviewIcon,
	},
	{ segment: "edit", label: SECTION_LABELS.edit ?? "", Icon: EventPageIcon },
	{
		segment: "sub-events",
		label: SECTION_LABELS["sub-events"] ?? "",
		Icon: SubEventsIcon,
	},
	{
		segment: "form-builder",
		label: SECTION_LABELS["form-builder"] ?? "",
		Icon: FormIcon,
	},
	{
		segment: "guests",
		label: SECTION_LABELS.guests ?? "",
		Icon: GuestsIcon,
	},
	{
		segment: "scan-qr",
		label: SECTION_LABELS["scan-qr"] ?? "",
		Icon: ScanIcon,
	},
	{
		segment: "goodies",
		label: SECTION_LABELS.goodies ?? "",
		Icon: GoodiesIcon,
	},
	{
		segment: "tickets",
		label: SECTION_LABELS.tickets ?? "",
		Icon: TicketsIcon,
	},
	{
		segment: "finance",
		label: SECTION_LABELS.finance ?? "",
		Icon: FinanceIcon,
	},
	{
		segment: "post-event",
		label: SECTION_LABELS["post-event"] ?? "",
		Icon: PostEventIcon,
	},
	{ segment: "cfp", label: SECTION_LABELS.cfp ?? "", Icon: CfpIcon },
	{
		segment: "schedule",
		label: SECTION_LABELS.schedule ?? "",
		Icon: ScheduleIcon,
	},
	{
		segment: "partners",
		label: SECTION_LABELS.partners ?? "",
		Icon: PartnersIcon,
	},
] as const;

/** Named in the sidebar but not built yet: each opens a placeholder page. */
const SOON: ReadonlySet<string> = new Set(["cfp", "schedule"]);

/**
 * The event dashboard's sidebar (SidePanel): every section the reader's role
 * opens, the one pressed marked at once while its page loads.
 */
export function EventSidebar({
	eventSlug,
	defaultExpanded,
	role,
	finance,
	mainEvent,
}: {
	eventSlug: string;
	defaultExpanded: boolean;
	/** The reader's role; only the sections it opens are listed. Every section until it is known. */
	role?: EventRole | undefined;
	/** Whether they may see the event's money; Finance is listed until it is known. */
	finance?: boolean | undefined;
	/**
	 * This event is itself a sub-event, with none of its own: Sub-events
	 * opens its main event's list instead (the address), or isn't listed for
	 * someone not on that event's team (null). Unknown while loading: listed,
	 * as on any event, so the row never moves for a main event's team.
	 */
	mainEvent?: { slug: string } | null | undefined;
}) {
	const segment = useSelectedLayoutSegment();
	// A section pressed is the chosen one at once, while its page loads.
	const { target } = usePendingNav();
	const going = target ? placeOf(target.pathname) : null;
	const current =
		going?.area === "event" && going.slug === eventSlug
			? going.section
			: (segment ?? "");

	const base = `/dashboard/${encodeURIComponent(eventSlug)}`;
	const items = SECTIONS.filter(
		({ segment: path }) =>
			(!role || opensSection(role, path)) &&
			(path !== FINANCE_SECTION || finance !== false) &&
			(path !== SUB_EVENTS_SECTION || mainEvent !== null),
	).map(({ segment: path, label, Icon }) => ({
		key: path,
		href:
			path === SUB_EVENTS_SECTION && mainEvent
				? `/dashboard/${encodeURIComponent(mainEvent.slug)}/${path}`
				: `${base}/${path}`,
		label,
		Icon,
		soon: SOON.has(path),
	}));

	return (
		<SidePanel
			label="Event"
			items={items}
			current={current}
			defaultExpanded={defaultExpanded}
		/>
	);
}
