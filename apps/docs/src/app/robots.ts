import type { MetadataRoute } from "next";
import { DOCS_ORIGIN } from "@/lib/shared";

// Only production invites crawlers: a preview build stays out of the index.
const isProduction = process.env.VERCEL_ENV === "production";

export default function robots(): MetadataRoute.Robots {
	return isProduction
		? {
				rules: { userAgent: "*", allow: "/" },
				sitemap: `${DOCS_ORIGIN}/sitemap.xml`,
			}
		: { rules: { userAgent: "*", disallow: "/" } };
}
