"use client";

import { createContext, type ReactNode, useContext } from "react";

/** Where a move inside the dashboard is going, while it is on its way. */
export type NavTarget = { pathname: string; search: string };

/**
 * Each page's loading skeleton, drawn by the server once and handed down, so
 * one can be shown the instant a link is pressed. They are the same elements
 * as each route's loading.tsx, so the hand-over to Next's own loading state
 * changes nothing on screen.
 */
export type DashboardSkeletons = {
	toolbar: ReactNode;
	organized: ReactNode;
	attending: ReactNode;
	eventHeader: ReactNode;
	overview: ReactNode;
	edit: ReactNode;
	formBuilder: ReactNode;
	guests: ReactNode;
	tickets: ReactNode;
	finance: ReactNode;
	scan: ReactNode;
	section: ReactNode;
	/** One pass, from the Attending list. */
	pass: ReactNode;
	/**
	 * Pages below a section, by their address under the event with ids as
	 * "*" (written {id} here): "post-event/thank-you", "tickets/{id}/design". A section page
	 * with its own skeleton is here too ("goodies", "post-event").
	 */
	pages: Readonly<Record<string, ReactNode>>;
	/** An organization's pages: its header, and each section's body. */
	orgHead: ReactNode;
	orgNew: ReactNode;
	org: Readonly<Record<string, ReactNode>>;
};

export type PendingNav = {
	/** Set from the press until the new page has been drawn. */
	target: NavTarget | null;
	/** Goes to an address inside the dashboard, showing its skeleton at once. */
	navigate: (href: string) => void;
	skeletons: DashboardSkeletons | null;
};

export const PendingNavContext = createContext<PendingNav>({
	target: null,
	navigate: (href) => window.location.assign(href),
	skeletons: null,
});

export function usePendingNav(): PendingNav {
	return useContext(PendingNavContext);
}

/** A dashboard address, as the part of the dashboard it opens. */
export type DashboardPlace =
	| { area: "lists"; view: "organized" | "attending" | "pass" }
	| {
			area: "event";
			slug: string;
			section: string;
			/** The address under the event, ids as "*": "post-event/sorry". */
			page: string;
	  }
	/** handle null is New organization; section "" is its Overview. */
	| { area: "org"; handle: string | null; section: string };

/**
 * /dashboard and /dashboard/attending are the lists, and a pass
 * (/dashboard/attending/{ticket}) opens under the same toolbar;
 * /dashboard/{event}/… is one event, its section and any page below it;
 * /dashboard/organizations/… an organization. "attending" and
 * "organizations" are reserved event addresses, so these never meet.
 * Anything else is not a page these skeletons know, and null: it keeps its
 * own loading.tsx.
 */
export function placeOf(pathname: string): DashboardPlace | null {
	const parts = pathname.split("/").filter(Boolean);
	if (parts[0] !== "dashboard" || parts.length > 6) return null;
	if (parts.length === 1) return { area: "lists", view: "organized" };
	const [, first = "", second, third] = parts;
	if (first === "attending") {
		if (second === undefined) return { area: "lists", view: "attending" };
		return parts.length === 3 ? { area: "lists", view: "pass" } : null;
	}
	if (first === "organizations") {
		if (second === "new" && parts.length === 3)
			return { area: "org", handle: null, section: "new" };
		if (second === undefined || parts.length > 4) return null;
		return { area: "org", handle: second, section: third ?? "" };
	}
	if (first === "settings") return null;
	let slug: string;
	try {
		slug = decodeURIComponent(first);
	} catch {
		return null;
	}
	// /dashboard/{event} on its own opens the Overview.
	const section = second ?? "overview";
	return { area: "event", slug, section, page: pageOf(parts.slice(2)) };
}

/**
 * The address under an event with its ids made "*", so every ticket's design
 * page is one page: ["tickets", "8f…", "design"] gives tickets, "*", design.
 */
function pageOf(rest: string[]): string {
	if (rest.length === 0) return "overview";
	return rest
		.map((part, i) =>
			(rest[0] === "tickets" || rest[1] === "certificates") &&
			i === (rest[0] === "tickets" ? 1 : 2)
				? "*"
				: part,
		)
		.join("/");
}
