import type { EventRole } from "@makemyevent/core";

/**
 * The dashboard's data shapes and URLs, in one place: the layout, both pages,
 * the toolbar and its client parts all read them. Plain types, no Prisma
 * import, so client parts can take them.
 */

/**
 * Somewhere a person's events live and new ones can be created: themselves,
 * or an organization they own. Events others invited them to are a
 * HostWorkspace instead.
 */
export type Workspace = {
	id: string;
	name: string;
	/** Where choosing it goes. The layout builds it, so the switcher stays dumb. */
	href: string;
	/** A person's own events, as opposed to an organization's. */
	personal: boolean;
	/** An organization's slug: what ?host= carries for it. */
	handle?: string;
	/** An organization's settings, for its team. */
	settingsHref?: string;
	/**
	 * Whether they may create events here: false for an organization where
	 * they are a volunteer. Left out, they may.
	 */
	canCreate?: boolean;
};

/** The workspaces new events can be created in. */
export function creatable<T extends Workspace>(workspaces: readonly T[]): T[] {
	return workspaces.filter((space) => space.canCreate !== false);
}

/**
 * Someone whose events this person is on the team of: one row each in the
 * workspace menu, under "Invited to". Not a place to create events in.
 */
export type HostWorkspace = {
	/** The host's user id, as the list's ?host= carries it. */
	id: string;
	name: string;
	href: string;
};

/**
 * Personal, said outright: ?host=me forgets the workspace /dashboard would
 * otherwise go back to (workspace-cookie.ts), then shows a plain /dashboard.
 */
export const PERSONAL_HREF = "/dashboard?host=me";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** An organization's slug, as packages/core's handle rules allow. */
const HANDLE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * The host a URL names, or null for the person's own workspace: an
 * organization by its slug (?host=playfest; slugs never change, so links
 * keep working), or a person who invited them by their id.
 */
export function parseHost(
	value: string | string[] | null | undefined,
): string | null {
	if (typeof value !== "string") return null;
	const lower = value.toLowerCase();
	if (UUID.test(lower)) return lower;
	return lower.length >= 3 && lower.length <= 30 && HANDLE.test(lower)
		? lower
		: null;
}

/** Whether ?host= names this workspace: by slug, or by id in older links. */
export function isWorkspace(
	space: { id: string; handle?: string },
	named: string | null,
): boolean {
	return named !== null && (space.handle === named || space.id === named);
}

/** Whether ?host= is a person's id rather than an organization's slug. */
export function isPersonId(named: string | null): named is string {
	return named !== null && UUID.test(named);
}

/**
 * The dashboard's two lists. Each is its own route — /dashboard and
 * /dashboard/attending — not a ?view= on one page: they hold different things
 * (a workspace's events, a person's tickets), so they get their own
 * skeletons, empty states and titles, and the toolbar in the layout above
 * them stays mounted while someone moves between the two.
 */
export type DashboardView = "organized" | "attending";

export const DASHBOARD_VIEWS: readonly DashboardView[] = [
	"organized",
	"attending",
];

/** The view a route segment names, or the default for anything else. */
export function viewFromSegment(segment: string | null): DashboardView {
	return DASHBOARD_VIEWS.find((view) => view === segment) ?? "organized";
}

/** The search box's text, bounded so a long URL cannot be pushed into a query. */
export function parseQuery(
	value: string | string[] | null | undefined,
): string {
	return typeof value === "string" ? value.slice(0, 120).trim() : "";
}

/**
 * A view's URL. The search rides along: the box is shared by both lists, so
 * the filter in it is too, and switching lists does not quietly empty it.
 * The host does only on Organized: Attending is the person's own tickets.
 */
export function viewHref(
	view: DashboardView,
	query: string,
	host: string | null = null,
): string {
	// Organized is the dashboard itself; Attending has its own address.
	if (view === "organized") return organizedHref(query, null, host);
	const path = `/dashboard/${view}`;
	return query ? `${path}?${new URLSearchParams({ q: query })}` : path;
}

/**
 * Where an organized event stands, as the status tabs split them. Worked out
 * from the event, never stored: "today" and "completed" change with the
 * clock, and a stored copy would go stale overnight.
 */
export type EventPhase =
	| "today"
	| "draft"
	| "upcoming"
	| "completed"
	| "cancelled";

export const EVENT_PHASES: readonly EventPhase[] = [
	"today",
	"draft",
	"upcoming",
	"completed",
	"cancelled",
];

export const PHASE_LABELS: Record<EventPhase, string> = {
	today: "Today",
	draft: "Draft",
	upcoming: "Upcoming",
	completed: "Completed",
	cancelled: "Cancelled",
};

/** The status filter a URL names, or null for all of them. */
export function parsePhase(
	value: string | string[] | null | undefined,
): EventPhase | null {
	return EVENT_PHASES.find((phase) => phase === value) ?? null;
}

/**
 * What one card on the Organized list needs, and nothing more. Times are ISO
 * strings so the shape crosses the server/client boundary unchanged.
 */
export type OrganizedEvent = {
	id: string;
	/** The event's address: /event/{slug} in public, /dashboard/{slug} here. */
	slug: string;
	/**
	 * Short public code, printed on passes: "TN-204". Null until codes exist;
	 * the card leaves it out.
	 */
	code: string | null;
	title: string;
	venue: string | null;
	/** Null on a draft whose dates are not set yet; a published event has both. */
	startsAt: string | null;
	endsAt: string | null;
	/** IANA zone the event happens in; dates are shown in it, not the viewer's. */
	timeZone: string | null;
	/** Anything but a draft: it has been public. */
	published: boolean;
	/** draft, published, completed or cancelled, as stored. */
	status: string;
	/** What the reader is to it; the card offers only what that role may do. */
	role: EventRole;
	registrations: number;
	/** Organizer-supplied artwork. Null until one is uploaded. */
	coverUrl: string | null;
	/** The public page, for the copy-link action. */
	publicUrl: string;
	/** The main event this is a sub-event of, or null. */
	parentId: string | null;
	/**
	 * Its sub-events that are in the same list, folded under its card
	 * (nestSubEvents). Empty for every other event.
	 */
	subEvents: readonly OrganizedEvent[];
};

/**
 * The Organized list's URL, /dashboard, with its search and status filter,
 * and the host whose events it shows when it is not the person's own.
 */
export function organizedHref(
	query: string,
	phase: EventPhase | null,
	host: string | null = null,
): string {
	const params = new URLSearchParams();
	if (host) params.set("host", host);
	if (query) params.set("q", query);
	if (phase) params.set("status", phase);
	const search = params.toString();
	return search ? `/dashboard?${search}` : "/dashboard";
}
