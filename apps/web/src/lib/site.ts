import type { Metadata } from "next";
import { env } from "@/lib/env";

/**
 * The one public address of the site. Search engines are told every page
 * lives here, whichever host served it, so www and the bare domain never
 * count as two copies of the same page. Fixed on purpose: a staging or
 * preview deployment must still point search engines at production.
 *
 * www, because that is the host production serves (the bare domain
 * redirects to it) and the one Google already chose. It must equal
 * production's NEXT_PUBLIC_APP_URL: sign-in returns there, and only a
 * deployment whose address matches this one is opened to search engines.
 */
export const SITE_ORIGIN = "https://www.makemyevent.org";

export const SITE_NAME = "MakeMyEvent";

/**
 * Only the production deployment invites crawlers. Staging, previews and
 * local builds tell them to stay out, so test data is never indexed.
 */
export const isProductionSite = new URL(env.appUrl).origin === SITE_ORIGIN;

/**
 * A public page's full address, always on SITE_ORIGIN, whichever deployment
 * renders it. Canonicals, share cards, structured data and the sitemap all
 * build addresses here, so a page has one spelling everywhere. The home
 * page is "https://www.makemyevent.org", no slash: Next.js writes its
 * canonical that way whatever it is given, so everything else matches it.
 */
export function siteUrl(path: string): string {
	const url = new URL(path, SITE_ORIGIN);
	return url.pathname === "/" && !url.search && !url.hash
		? url.origin
		: url.href;
}

/** Pages that are public and worth finding in search, for the sitemap. */
export const PUBLIC_PATHS = [
	"/",
	"/events",
	"/about",
	"/contact",
	"/pricing",
	"/privacy-policy",
	"/terms-of-service",
	"/refund-policy",
	"/use-cases",
	"/compare",
] as const;

/** The guide pages under /use-cases and /compare, one per entry in lib/guides.ts. */
type GuidePath = `/use-cases/${string}` | `/compare/${string}`;

type PublicPath = (typeof PUBLIC_PATHS)[number] | GuidePath;

/**
 * The share card every public page shows when its link is posted in a chat
 * or on social media: the route in app/social-card renders it once, at build.
 * Event pages set their own poster instead.
 */
export const SOCIAL_CARD = {
	url: "/social-card",
	width: 1200,
	height: 630,
	alt: "MakeMyEvent — event pages, registration, QR passes and check-in",
} as const;

/**
 * Metadata for an indexable page: its title and description, the address
 * search engines should treat as the original, and the preview card shown
 * when the link is shared in a chat or on social media.
 */
export function publicPageMetadata({
	path,
	title,
	description,
}: {
	path: PublicPath;
	title: string | { absolute: string };
	description: string;
}): Metadata {
	const shareTitle =
		typeof title === "string" ? `${title} — ${SITE_NAME}` : title.absolute;
	return {
		title,
		description,
		alternates: { canonical: siteUrl(path) },
		openGraph: {
			type: "website",
			siteName: SITE_NAME,
			url: siteUrl(path),
			title: shareTitle,
			description,
			images: [{ ...SOCIAL_CARD, type: "image/png" }],
		},
		twitter: {
			card: "summary_large_image",
			title: shareTitle,
			description,
			images: [SOCIAL_CARD.url],
		},
	};
}
