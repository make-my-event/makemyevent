import type { MetadataRoute } from "next";
import { sitemapEvents, sitemapOrganizations } from "@/lib/event-directory";
import { COMPARISONS, USE_CASES } from "@/lib/guides";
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
	const paths = [
		...PUBLIC_PATHS,
		...USE_CASES.map((page) => `/use-cases/${page.slug}`),
		...COMPARISONS.map((page) => `/compare/${page.slug}`),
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
		...paths.map((path) => ({ url: siteUrl(path) })),
		...events.map((event) => ({
			url: siteUrl(`/event/${encodeURIComponent(event.slug)}`),
			lastModified: event.updatedAt,
		})),
		...organizations.map((org) => ({ url: siteUrl(`/${org.handle}`) })),
	];
}
