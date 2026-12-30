import {
	editableLink,
	isLinkKind,
	managesTeam,
	orgKindLabel,
	PLATFORMS,
} from "@makemyevent/core";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { CopyLinkButton } from "@/app/dashboard/[event]/overview/copy-link-button";
import { TeamCardSkeleton } from "@/app/dashboard/[event]/overview/team-card";
import { LinkKindIcon } from "@/app/dashboard/[event]/edit/link-icons";
import { EditIcon, PinIcon } from "@/components/icons";
import { env } from "@/lib/env";
import { monogram } from "@/lib/initials";
import { imageUrl } from "@/lib/storage";
import form from "../new/org.module.css";
import { CohostingsSection } from "./cohostings-section";
import { orgSettings, ownersOrganizations, settingsPath } from "./load-org";
import { ProfileForm } from "./profile-form";
import styles from "./settings.module.css";
import { TeamSection } from "./team-section";

type Props = {
	params: Promise<{ handle: string }>;
	searchParams: Promise<{ edit?: string | string[] }>;
};

/** Names the organization in the tab; the read is shared with the page. */
export async function generateMetadata({
	params,
	searchParams,
}: Props): Promise<Metadata> {
	const [{ org }, { edit }] = await Promise.all([
		orgSettings((await params).handle),
		searchParams,
	]);
	return {
		title: `${edit === undefined ? "Overview" : "Edit profile"} · ${org.name}`,
		robots: { index: false, follow: false },
	};
}

/**
 * Overview: the organization's profile as it is, and its team below. The
 * owner and admins have a pencil that opens the same card as a form
 * (?edit); everyone else on the team sees it as it is.
 */
export default async function OverviewPage({ params, searchParams }: Props) {
	const { handle } = await params;
	const [{ org, role }, owned, { edit }] = await Promise.all([
		orgSettings(handle),
		ownersOrganizations(handle),
		searchParams,
	]);
	const canEdit = managesTeam(role);
	const viewHref = settingsPath(handle);
	const logoUrl = org.logoPath ? imageUrl(`${org.logoPath}-256.webp`) : null;

	if (edit !== undefined && canEdit)
		return (
			<ProfileForm
				viewHref={viewHref}
				orgId={org.id}
				handle={org.handle}
				parents={owned.filter((other) => other.id !== org.id)}
				logoUrl={logoUrl}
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

	const kindLabel = orgKindLabel(org.kind ?? "");
	const parent = owned.find((other) => other.id === org.parentId);
	const links = org.links.flatMap((link) =>
		isLinkKind(link.kind) ? [{ kind: link.kind, url: link.url }] : [],
	);
	const empty = !kindLabel && !org.city && !org.tagline && !parent;

	return (
		<div className={styles.profile}>
			<section
				className={`${form.card} ${styles.view}`}
				aria-labelledby="profile-heading"
			>
				<div className={styles.cardHead}>
					<h2 className={styles.sectionTitle} id="profile-heading">
						Profile
					</h2>
					{canEdit ? (
						<Link
							className={styles.pencil}
							href={`${viewHref}?edit`}
							title="Edit profile"
						>
							<EditIcon />
							<span className={styles.srOnly}>Edit profile</span>
						</Link>
					) : null}
				</div>

				<div className={styles.viewBody}>
					<span className={styles.viewMark} aria-hidden="true">
						{logoUrl ? (
							// biome-ignore lint/performance/noImgElement: a fixed square from our own storage, already 256px
							<img src={logoUrl} alt="" width={96} height={96} />
						) : (
							monogram(org.name)
						)}
					</span>
					<div className={styles.viewText}>
						<p className={styles.viewName}>{org.name}</p>
						<div className={styles.viewSlug}>
							<a className={styles.viewAddress} href={`/${org.handle}`}>
								makemyevent.org/{org.handle}
							</a>
							<CopyLinkButton url={`${env.appUrl}/${org.handle}`} />
						</div>
						{kindLabel || org.city ? (
							<p className={form.meta}>
								{kindLabel ? (
									<span className={form.badge}>{kindLabel}</span>
								) : null}
								{org.city ? (
									<span className={form.place}>
										<PinIcon />
										{org.city}
									</span>
								) : null}
							</p>
						) : null}
						{org.tagline ? (
							<p className={styles.viewTagline}>{org.tagline}</p>
						) : null}
						{parent ? (
							<p className={styles.viewMuted}>Part of {parent.name}</p>
						) : null}
						{empty ? (
							<p className={styles.viewMuted}>
								{canEdit
									? "No type, location or tagline yet. Add them with the pencil."
									: "No type, location or tagline yet."}
							</p>
						) : null}
					</div>
				</div>

				{links.length > 0 ? (
					<ul className={styles.viewLinks} aria-label="Links">
						{links.map((link) => (
							<li key={`${link.kind}:${link.url}`}>
								<a
									className={styles.viewLink}
									href={link.url}
									target="_blank"
									rel="noopener noreferrer"
									title={PLATFORMS[link.kind].label}
								>
									<LinkKindIcon kind={link.kind} />
									<span className={styles.srOnly}>
										{PLATFORMS[link.kind].label}
									</span>
								</a>
							</li>
						))}
					</ul>
				) : null}
			</section>

			<Suspense fallback={<TeamCardSkeleton />}>
				<TeamSection handle={handle} />
			</Suspense>

			{/* Under the team, so it never pushes anything down as it arrives:
			    it shows only when there is something to answer or list. */}
			<Suspense fallback={null}>
				<CohostingsSection handle={handle} />
			</Suspense>
		</div>
	);
}
