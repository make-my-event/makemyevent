import { isLinkKind, orgKindLabel, PLATFORMS } from "@makemyevent/core";
import type { Metadata } from "next";
import Link from "next/link";
import { asUser } from "@/lib/db";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { LinkKindIcon } from "@/app/dashboard/[event]/edit/link-icons";
import backdrop from "@/app/dashboard/backdrop.module.css";
import { PinIcon } from "@/components/icons";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { siteUrl } from "@/lib/site";
import { organizationEvents } from "@/lib/event-directory";
import { monogram } from "@/lib/initials";
import { type PublicOrg, publicOrganization } from "@/lib/public-org";
import { imageUrl } from "@/lib/storage";
import { getCurrentUser } from "@/lib/supabase/identity";
import { HubEvents } from "./hub-events";
import styles from "./hub.module.css";

/**
 * An organization's public page: makemyevent.org/{handle}.
 *
 *   [ logo  Name                     ]
 *   [       College club · Kochi     ]
 *   [       Tagline                  ]
 *   [       Part of Parent           ]
 *   Upcoming events            2 events
 *   [card] [card] [card]       (the /events directory's cards)
 *   Past events      (only when one ended in the last 7 days)
 *
 * Every other top-level page wins over this one (Next matches fixed
 * segments first), and no handle may be one of their names
 * (RESERVED_HANDLES), so the two never meet. Anything that is not a
 * handle's shape is "not found" without asking the database.
 *
 * Not for search engines yet: whether to list them is still to decide.
 */

type Props = { params: Promise<{ handle: string }> };

const SHAPE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

async function load(raw: string): Promise<PublicOrg | null> {
	const handle = decodeURIComponent(raw);
	if (handle.length < 3 || handle.length > 30 || !SHAPE.test(handle))
		return null;
	return publicOrganization(handle);
}

const pageUrl = (handle: string) => siteUrl(`/${handle}`);
const logoOf = (org: PublicOrg) =>
	org.logoPath ? imageUrl(`${org.logoPath}-256.webp`) : null;

/**
 * Search engines index an organization's page only while it lists events:
 * the same two reads the page itself shows (cached, so this adds no query).
 * A page with nothing on it but a name is thin, and anyone can make one, so
 * it stays out, as Google advises for pages from accounts with no record yet
 * (Search Central, "Prevent user-generated spam", updated 2026-10-26) and as
 * Meetup does for its group pages. Links on it are still followed, so its
 * events are found.
 */
async function hasListedEvents(organizationId: string): Promise<boolean> {
	const [upcoming, past] = await Promise.all([
		organizationEvents(organizationId, "upcoming"),
		organizationEvents(organizationId, "past"),
	]);
	return upcoming.total + past.total > 0;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
	const org = await load((await params).handle);
	if (!org) return { title: "Page not found", robots: { index: false } };
	const description = org.tagline ?? `${org.name} on MakeMyEvent.`;
	const logo = logoOf(org);
	return {
		title: org.name,
		description,
		alternates: { canonical: pageUrl(org.handle) },
		robots: (await hasListedEvents(org.id))
			? { index: true, follow: true }
			: { index: false, follow: true },
		openGraph: {
			type: "website",
			title: org.name,
			description,
			url: pageUrl(org.handle),
			...(logo
				? { images: [{ url: logo, width: 256, height: 256, alt: "" }] }
				: {}),
		},
		twitter: { card: "summary" },
	};
}

export default async function OrganizationPage({ params }: Props) {
	const org = await load((await params).handle);
	if (!org) notFound();
	const logo = logoOf(org);
	const kind = orgKindLabel(org.kind);
	const links = org.links.flatMap((link) =>
		isLinkKind(link.kind) ? [{ kind: link.kind, url: link.url }] : [],
	);

	return (
		<>
			<SiteHeader />
			<div className={backdrop.backdrop} aria-hidden="true" />
			<main className={styles.page} id="main">
				<article className={`${styles.card} ${styles.profile}`}>
					<span className={styles.mark}>
						{logo ? (
							// biome-ignore lint/performance/noImgElement: already a 256px WebP this server made; sized, so nothing shifts
							<img src={logo} alt={`${org.name} logo`} width={96} height={96} />
						) : (
							<span aria-hidden="true">{monogram(org.name)}</span>
						)}
					</span>
					<div className={styles.text}>
						<h1 className={styles.name}>{org.name}</h1>
						{kind || org.city ? (
							<p className={styles.meta}>
								{kind ? <span className={styles.badge}>{kind}</span> : null}
								{org.city ? (
									<span className={styles.place}>
										<PinIcon />
										{org.city}
									</span>
								) : null}
							</p>
						) : null}
						{org.tagline ? (
							<p className={styles.tagline}>{org.tagline}</p>
						) : null}
						{org.parent ? (
							<p className={styles.parent}>
								Part of{" "}
								<Link href={`/${org.parent.handle}`}>{org.parent.name}</Link>
							</p>
						) : null}
						{links.length > 0 ? (
							<ul className={styles.links} aria-label="Links">
								{links.map((link) => (
									<li key={link.url}>
										<a
											className={styles.iconLink}
											href={link.url}
											target={
												link.url.startsWith("https:") ? "_blank" : undefined
											}
											rel="noopener noreferrer nofollow ugc"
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
					</div>
					{/* Its own boundary: the page never waits on the session. */}
					<Suspense fallback={null}>
						<OwnerActions
							orgId={org.id}
							ownerUserId={org.ownerUserId}
							handle={org.handle}
						/>
					</Suspense>
				</article>

				<HubEvents organizationId={org.id} name={org.name} />
			</main>
			<SiteFooter />
		</>
	);
}

/**
 * For the owner and admins: the way to change what this page shows. An
 * admin's role is read whatever their sign-in level; settings ask for the
 * second step if it is needed.
 */
async function OwnerActions({
	orgId,
	ownerUserId,
	handle,
}: {
	orgId: string;
	ownerUserId: string;
	handle: string;
}) {
	const user = await getCurrentUser();
	if (!user) return null;
	if (user.id !== ownerUserId) {
		const [row] = await asUser(
			user,
			(tx) =>
				tx.$queryRaw<{ role: string | null }[]>`
				SELECT app.org_role(${orgId}::uuid) AS role
			`,
		);
		if (row?.role !== "admin") return null;
	}
	return (
		<Link
			className={styles.edit}
			href={`/dashboard/organizations/${handle}?edit`}
		>
			Edit profile
		</Link>
	);
}
