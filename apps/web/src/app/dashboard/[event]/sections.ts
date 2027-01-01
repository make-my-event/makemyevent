import type { EventRole } from "@makemyevent/core";

/**
 * Which sections each role opens. Volunteers run the door: the overview, the
 * guest list and the scanner. Everyone else on the team opens every section.
 *
 * This decides what the sidebar shows and which pages let someone in; the
 * database's row-level security decides what each role can read and change,
 * whatever a page shows.
 */
const VOLUNTEER_SECTIONS: ReadonlySet<string> = new Set([
	"overview",
	"guests",
	"scan-qr",
]);

export function opensSection(role: EventRole, section: string): boolean {
	return role !== "volunteer" || VOLUNTEER_SECTIONS.has(section);
}

/**
 * Finance is not opened by a role alone: an organization's organizers reach
 * every event of it, but not its money. The database answers who may
 * (app.finance_access); this only says the section is that one.
 */
export const FINANCE_SECTION = "finance";

/**
 * A main event's sub-events (20270121090000_sub_events). Not listed on a
 * sub-event: one level only, and its header links back to its main event.
 */
export const SUB_EVENTS_SECTION = "sub-events";

/**
 * Every section's name, by its address segment. The sidebar draws them; a
 * section without a page of its own yet shows a placeholder under its name.
 */
export const SECTION_LABELS: Readonly<Record<string, string>> = {
	overview: "Overview",
	edit: "Event Page",
	"sub-events": "Sub-events",
	"form-builder": "Form Builder",
	cfp: "CFP",
	guests: "Guests",
	"scan-qr": "Scan QR",
	goodies: "Goodies",
	"post-event": "Post Event",
	schedule: "Schedule",
	tickets: "Tickets",
	finance: "Finance",
	partners: "Partners & Sponsors",
};
