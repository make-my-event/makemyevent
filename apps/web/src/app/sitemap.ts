import type { MetadataRoute } from "next";
import { sitemapEvents, sitemapOrganizations } from "@/lib/event-directory";
import { COMPARISONS, type Guide, USE_CASES } from "@/lib/guides";
import { PAGE_UPDATED } from "@/lib/page-dates";
import { PUBLIC_PATHS, siteUrl } from "@/lib/site";

/**
 * Read when asked, not at build: the event list comes from the database,
 * through a cache that an event's change clears (lib/event-directory.ts).
 */
export const dynamic = "force-dynamic";

/**
 * The public pages, for search engines. Only pages anyone may read are
 * listed: nothing behind sign-in, and nothing that would point at it. Event
 * and organization pages are those the page itself lets search engines index.
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
	// A page's lastModified only where its content date is known: a guess
	// would teach crawlers to ignore the field.
	const dated: Record<string, string> = PAGE_UPDATED;
	const guide = (base: string) => (page: Guide) => ({
		path: `${base}/${page.slug}`,
		updated: page.updated,
	});
	const pages: { path: string; updated: string | undefined }[] = [
		...PUBLIC_PATHS.map((path) => ({ path, updated: dated[path] })),
		...USE_CASES.map(guide("/use-cases")),
		...COMPARISONS.map(guide("/compare")),
	];
	// A database failure leaves the site's own pages listed, never an error.
	const [events, organizations] = await Promise.all([
		sitemapEvents().catch((error: unknown) => {
			console.error("sitemap.events_failed", error);
			return [];
		}),
		sitemapOrganizations().catch((error: unknown) => {
			console.error("sitemap.organizations_failed", error);
			return [];
		}),
	]);
	return [
		...pages.map((page) => ({
			url: siteUrl(page.path),
			...(page.updated ? { lastModified: page.updated } : {}),
		})),
		...events.map((event) => ({
			url: siteUrl(`/event/${encodeURIComponent(event.slug)}`),
			lastModified: event.updatedAt,
		})),
		...organizations.map((org) => ({ url: siteUrl(`/${org.handle}`) })),
	];
}
