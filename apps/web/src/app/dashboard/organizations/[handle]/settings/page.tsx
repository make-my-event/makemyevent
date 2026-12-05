import { editableLink, isLinkKind } from "@makemyevent/core";
import type { Metadata } from "next";
import { imageUrl } from "@/lib/storage";
import { managedOrganization, ownersOrganizations } from "./load-org";
import { ProfileForm } from "./profile-form";

type Props = { params: Promise<{ handle: string }> };

/** Names the organization in the tab; the read is shared with the page. */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
	const { org } = await managedOrganization((await params).handle);
	return {
		title: `Profile · ${org.name}`,
		robots: { index: false, follow: false },
	};
}

/**
 * Profile: what the organization's public page shows. The same fields as
 * on create, less the address (fixed once created), plus the social links.
 *
 * "Part of" lists the other organizations its owner owns, as on create.
 * The owner and admins only; the rest of the team is sent to Team members.
 */
export default async function ProfileSettingsPage({ params }: Props) {
	const { handle } = await params;
	// Both at once: neither needs the other.
	const [{ org }, owned] = await Promise.all([
		managedOrganization(handle),
		ownersOrganizations(handle),
	]);
	const parents = owned.filter((other) => other.id !== org.id);

	return (
		<ProfileForm
			orgId={org.id}
			handle={org.handle}
			parents={parents}
			logoUrl={org.logoPath ? imageUrl(`${org.logoPath}-256.webp`) : null}
			saved={{
				name: org.name,
				kind: org.kind ?? "",
				city: org.city ?? "",
				tagline: org.tagline ?? "",
				parentId: org.parentId ?? "",
				// As the owner would type them: handles, not addresses.
				links: org.links.flatMap((link, i) =>
					isLinkKind(link.kind)
						? [
								{
									id: `s${i}`,
									kind: link.kind,
									value: editableLink(link.kind, link.url),
								},
							]
						: [],
				),
			}}
		/>
	);
}
