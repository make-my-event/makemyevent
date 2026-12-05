import "server-only";
import { revalidateTag, unstable_cache } from "next/cache";
import { asVisitor } from "./db";

/**
 * An organization as its public page shows it: /{handle}. Read as a visitor
 * (row-level security lets anyone read organizations), and cached for a few
 * minutes under a tag that each change clears.
 */

export type PublicOrg = {
	id: string;
	/** Server-side only: whether the reader may open its settings. */
	ownerUserId: string;
	handle: string;
	name: string;
	kind: string | null;
	city: string | null;
	tagline: string | null;
	logoPath: string | null;
	parent: { handle: string; name: string } | null;
	links: { kind: string; url: string }[];
};

const FIVE_MINUTES = 300;
const orgTag = (handle: string) => `public-org:${handle}`;

export function publicOrganization(handle: string): Promise<PublicOrg | null> {
	return unstable_cache(
		() =>
			asVisitor((tx) =>
				tx.organization.findUnique({
					where: { handle },
					select: {
						id: true,
						ownerUserId: true,
						handle: true,
						name: true,
						kind: true,
						city: true,
						tagline: true,
						logoPath: true,
						parent: { select: { handle: true, name: true } },
						links: {
							orderBy: { position: "asc" },
							select: { kind: true, url: true },
						},
					},
				}),
			),
		["public-org", handle],
		{ revalidate: FIVE_MINUTES, tags: [orgTag(handle)] },
	)();
}

/**
 * After a change to the organization at this handle, or a new one taking
 * it: a "not found" may have been cached for it before it existed.
 */
export function publicOrgChanged(handle: string): void {
	revalidateTag(orgTag(handle));
}
