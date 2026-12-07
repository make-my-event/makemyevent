import type { Tx } from "@makemyevent/db";
import { organizedHref, PERSONAL_HREF, type Workspace } from "./types";

/**
 * The person's display name, from the session the server has verified: the
 * name Google gave, else the email. Shown in the header and as the personal
 * host, and stored as users.display_name (1 to 100 characters).
 */
export function displayNameOf(user: {
	email?: string | undefined;
	user_metadata?: { full_name?: unknown; name?: unknown } | undefined;
}): string {
	const metadata = user.user_metadata ?? {};
	const candidates = [metadata.full_name, metadata.name, user.email];
	for (const value of candidates) {
		if (typeof value === "string" && value.trim())
			return value.trim().slice(0, 100);
	}
	return "Your events";
}

/**
 * The person's own workspace alone: for places that show only Personal
 * before anything is read (the home page's Create button).
 */
export function workspacesFor(user: Parameters<typeof displayNameOf>[0]) {
	return [
		{
			id: "me",
			name: displayNameOf(user),
			href: PERSONAL_HREF,
			personal: true,
		},
	] as const satisfies readonly Workspace[];
}

/**
 * Whom the person can create and list events for: themselves (Personal),
 * then each organization they own or are on the team of, by name (a
 * volunteer's is listed, not created in). An organization's workspace is
 * /dashboard?host={its slug}, beside the people who invited them, whose ids
 * ride on the same parameter.
 */
export async function ownWorkspaces(
	tx: Tx,
	user: Parameters<typeof displayNameOf>[0] & { id: string },
): Promise<Workspace[]> {
	// Theirs, and those whose team they have joined; row-level security
	// shows a person their own memberships.
	const orgs = await tx.organization.findMany({
		where: {
			OR: [
				{ ownerUserId: user.id },
				{ members: { some: { userId: user.id } } },
			],
		},
		select: {
			id: true,
			name: true,
			handle: true,
			ownerUserId: true,
			members: { where: { userId: user.id }, select: { role: true } },
		},
		orderBy: { name: "asc" },
	});
	return [
		...workspacesFor(user),
		...orgs.map((org) => ({
			id: org.id,
			name: org.name,
			href: organizedHref("", null, org.handle),
			personal: false,
			handle: org.handle,
			settingsHref: `/dashboard/organizations/${org.handle}`,
			// A volunteer runs the door at its events; they create none.
			canCreate:
				org.ownerUserId === user.id || org.members[0]?.role !== "volunteer",
		})),
	];
}
