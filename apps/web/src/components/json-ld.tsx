import { BUSINESS, PAID_TICKET_FEE_TEXT } from "@/lib/business";
import { SITE_NAME, SITE_ORIGIN, siteUrl } from "@/lib/site";

/**
 * Structured data for search engines and AI answer engines (schema.org,
 * JSON-LD). Every fact here is one the visible pages also state, read from
 * the same source: nothing is claimed only to machines. No ratings or
 * reviews, because there are none to cite, and no sameAs links until the
 * profiles exist and are verified.
 */

type Thing = Record<string, unknown>;

/** A data block, not a script: browsers never run it, so the CSP is unaffected. */
export function JsonLd({ data }: { data: Thing | Thing[] }) {
	// "<" escaped so no value can close the tag early.
	const json = JSON.stringify(data).replace(/</g, "\\u003c");
	return (
		<script
			type="application/ld+json"
			// biome-ignore lint/security/noDangerouslySetInnerHtml: JSON from our own constants, with < escaped
			dangerouslySetInnerHTML={{ __html: json }}
		/>
	);
}

const ORG_ID = `${SITE_ORIGIN}/#organization`;

export const ORGANIZATION: Thing = {
	"@type": "Organization",
	"@id": ORG_ID,
	name: BUSINESS.name,
	url: siteUrl("/"),
	logo: `${SITE_ORIGIN}/makemyevent-symbol-467x512.png`,
	email: BUSINESS.email,
	telephone: BUSINESS.phone,
	founder: { "@type": "Person", name: BUSINESS.owner },
	address: {
		"@type": "PostalAddress",
		streetAddress: BUSINESS.address.lines.join(", "),
		addressRegion: BUSINESS.address.region,
		postalCode: BUSINESS.address.postcode,
		addressCountry: "IN",
	},
	contactPoint: {
		"@type": "ContactPoint",
		contactType: "customer support",
		email: BUSINESS.email,
		telephone: BUSINESS.phone,
		areaServed: "IN",
		availableLanguage: ["en"],
	},
};

export const WEBSITE: Thing = {
	"@type": "WebSite",
	"@id": `${SITE_ORIGIN}/#website`,
	name: SITE_NAME,
	url: siteUrl("/"),
	publisher: { "@id": ORG_ID },
	inLanguage: "en-IN",
};

export const SOFTWARE: Thing = {
	"@type": "WebApplication",
	"@id": `${SITE_ORIGIN}/#app`,
	name: SITE_NAME,
	url: siteUrl("/"),
	applicationCategory: "BusinessApplication",
	applicationSubCategory: "Event registration and ticketing",
	operatingSystem: "Any (web browser)",
	description:
		"Event pages, registration forms, free and paid tickets, emailed QR passes and phone-based check-in for colleges, clubs and independent organisers.",
	publisher: { "@id": ORG_ID },
	offers: [
		{
			"@type": "Offer",
			name: "Free events",
			price: "0",
			priceCurrency: "INR",
			description: "No fee for events with free tickets.",
		},
		{
			"@type": "Offer",
			name: "Paid events",
			price: "0",
			priceCurrency: "INR",
			description: `Nothing upfront; ${PAID_TICKET_FEE_TEXT} per paid ticket sold, payment gateway fee included.`,
		},
	],
};

/** A page's place in the site, for the trail search results show under a link. */
export function breadcrumbs(trail: { name: string; path: string }[]): Thing {
	return {
		"@type": "BreadcrumbList",
		itemListElement: trail.map((step, i) => ({
			"@type": "ListItem",
			position: i + 1,
			name: step.name,
			item: siteUrl(step.path),
		})),
	};
}

/**
 * A content page, with when its words last changed (lib/page-dates.ts, or a
 * guide's `updated`). The same date shows on the page itself.
 */
export function webPage(page: {
	path: string;
	name: string;
	description: string;
	dateModified: string;
}): Thing {
	const url = siteUrl(page.path);
	return {
		"@type": "WebPage",
		"@id": `${url}#webpage`,
		url,
		name: page.name,
		description: page.description,
		dateModified: page.dateModified,
		inLanguage: "en-IN",
		isPartOf: { "@id": `${SITE_ORIGIN}/#website` },
		publisher: { "@id": ORG_ID },
	};
}

/** One graph, so the pieces can point at each other by @id. */
export function graph(...things: Thing[]): Thing {
	return { "@context": "https://schema.org", "@graph": things };
}
