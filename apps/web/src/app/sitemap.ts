import type { MetadataRoute } from "next";
import { COMPARISONS, USE_CASES } from "@/lib/guides";
import { PUBLIC_PATHS, SITE_ORIGIN } from "@/lib/site";

/**
 * The public pages, for search engines. Only pages anyone may read are
 * listed: nothing behind sign-in, and nothing that would point at it.
 */
export default function sitemap(): MetadataRoute.Sitemap {
	const paths = [
		...PUBLIC_PATHS,
		...USE_CASES.map((page) => `/use-cases/${page.slug}`),
		...COMPARISONS.map((page) => `/compare/${page.slug}`),
	];
	return paths.map((path) => ({ url: new URL(path, SITE_ORIGIN).href }));
}
