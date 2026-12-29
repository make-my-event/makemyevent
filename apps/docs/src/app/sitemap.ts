import type { MetadataRoute } from "next";
import { DOCS_ORIGIN } from "@/lib/shared";
import { source } from "@/lib/source";

export default function sitemap(): MetadataRoute.Sitemap {
	return source.getPages().map((page) => ({
		url: new URL(page.url, DOCS_ORIGIN).href,
	}));
}
