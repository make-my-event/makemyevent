import "server-only";
import { type EventRole, managesTeam } from "@makemyevent/core";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { claimInvites } from "@/app/dashboard/claim-invites";
import { asUser } from "@/lib/db";
import { requireUser } from "@/lib/require-user";

const HANDLE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export type OrgRole = EventRole;

export function settingsPath(handle: string, section?: string): string {
	const base = `/dashboard/organizations/${encodeURIComponent(handle)}/settings`;
	return section ? `${base}/${section}` : base;
}

/**
 * The organization at this handle and the signed-in person's role in it,
 * once per request. A 404 for anyone not on its team, so settings never say
 * whether an address exists.
 *
 * Asked as for an event's dashboard ("team"): those who run an organization
 * with others in it must have two-step sign-in, a volunteer need not. The
 * role is the database's (app.org_access), which gives no role but a
 * volunteer's below the second step, so the page and the rules agree.
 */
export const orgSettings = cache(async (handle: string) => {
	const user = await requireUser(settingsPath(handle), "team");
	if (!HANDLE.test(handle) || handle.length < 3 || handle.length > 30)
		notFound();
	const found = await asUser(user, async (tx) => {
		// An invitation to this organization counts from the first visit.
		await claimInvites(tx, user);
		const org = await tx.organization.findUnique({
			where: { handle },
			select: {
				id: true,
				handle: true,
				name: true,
				kind: true,
				city: true,
				tagline: true,
				logoPath: true,
				parentId: true,
				ownerUserId: true,
				links: {
					orderBy: { position: "asc" },
					select: { kind: true, url: true },
				},
			},
		});
		if (!org) return null;
		const [row] = await tx.$queryRaw<{ role: OrgRole | null }[]>`
			SELECT app.org_access(${org.id}::uuid) AS role
		`;
		return row?.role ? { org, role: row.role } : null;
	});
	if (!found) notFound();
	return { user, ...found };
});

/**
 * The same, for a section only the owner and admins open (Profile). Anyone
 * else on the team is sent to Team members, which they may see.
 */
export const managedOrganization = cache(async (handle: string) => {
	const settings = await orgSettings(handle);
	if (!managesTeam(settings.role)) redirect(settingsPath(handle, "team"));
	return settings;
});

/**
 * Every organization the owner of this one owns, for the "Part of" list: a
 * parent must be the owner's, whoever is editing. The page leaves out the
 * one being edited.
 */
export const ownersOrganizations = cache(async (handle: string) => {
	const { user, org } = await orgSettings(handle);
	return asUser(user, (tx) =>
		tx.organization.findMany({
			where: { ownerUserId: org.ownerUserId },
			select: { id: true, name: true },
			orderBy: { name: "asc" },
		}),
	);
});
