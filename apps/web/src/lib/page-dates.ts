/**
 * When each public content page's words last changed, ISO date. Shown under
 * the page's heading, sent as dateModified in its structured data and as
 * lastModified in the sitemap. Change a date only when the page's content
 * changes (a fee, a feature, a fact), never on a timer. The use-case and
 * comparison pages keep theirs in lib/guides.ts, as `updated`.
 */
export const PAGE_UPDATED = {
	"/pricing": "2026-12-28",
	"/about": "2026-12-09",
	"/use-cases": "2026-12-03",
	"/compare": "2026-12-09",
} as const satisfies Record<string, string>;

export type DatedPath = keyof typeof PAGE_UPDATED;
