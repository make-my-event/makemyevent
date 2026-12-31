import { z } from "zod";
import { normalizeLink } from "./links.ts";

/**
 * Partners and sponsors (20270120090000_event_sponsors): the organizer's own
 * tiers, each with a logo size, and the sponsors in them. The database holds
 * every rule; this reads the organizer's form the same way, so it can say
 * which field is wrong before saving.
 */

export const SPONSOR_SIZES = ["large", "medium", "small"] as const;
export type SponsorSize = (typeof SPONSOR_SIZES)[number];

export const SPONSOR_TIER_NAME_MAX = 40;
export const SPONSOR_NAME_MAX = 80;
/** Bounds on one page: twenty tiers, two hundred sponsors in all. */
export const SPONSOR_TIERS_MAX = 20;
export const SPONSORS_MAX = 200;

/** Offered while typing a tier's name; any other name is fine. */
export const SPONSOR_TIER_SUGGESTIONS = [
	"Title sponsor",
	"Gold",
	"Silver",
	"Bronze",
	"Community partner",
	"Media partner",
] as const;

export function isSponsorSize(value: unknown): value is SponsorSize {
	return (
		typeof value === "string" &&
		(SPONSOR_SIZES as readonly string[]).includes(value)
	);
}

export const sponsorTierInput = z.object({
	name: z.string().max(200),
	size: z.string().max(10),
});

export const sponsorInput = z.object({
	tierId: z.string().max(40),
	name: z.string().max(400),
	/** As typed: acme.com or a pasted https link; empty for none. */
	url: z.string().max(4096),
	/** events/{event}/sponsor-{uuid}.webp from the upload route, or null. */
	logoPath: z.string().max(512).nullable(),
});

export type SponsorTierField = "name" | "size";
export type SponsorField = "tierId" | "name" | "url" | "logoPath";

type Read<T, F> =
	| { ok: true; value: T }
	| { ok: false; field: F; message: string };

/** Collapses runs of spaces, as the name reads on the page. */
function tidy(text: string): string {
	return text.trim().replace(/\s+/g, " ");
}

export function readSponsorTier(
	input: z.infer<typeof sponsorTierInput>,
): Read<{ name: string; size: SponsorSize }, SponsorTierField> {
	const name = tidy(input.name);
	if (!name)
		return {
			ok: false,
			field: "name",
			message: "Name the tier, like Gold or Community partner.",
		};
	if (name.length > SPONSOR_TIER_NAME_MAX)
		return {
			ok: false,
			field: "name",
			message: `Keep it to ${SPONSOR_TIER_NAME_MAX} characters.`,
		};
	if (!isSponsorSize(input.size))
		return { ok: false, field: "size", message: "Pick a logo size." };
	return { ok: true, value: { name, size: input.size } };
}

/** A logo this event's upload route stored: nothing else is accepted. */
export function isSponsorLogoPath(eventId: string, path: string): boolean {
	return (
		path.startsWith(`events/${eventId}/sponsor-`) &&
		/^events\/[0-9a-f-]{36}\/sponsor-[0-9a-f-]{36}\.webp$/.test(path)
	);
}

export function readSponsor(
	eventId: string,
	input: z.infer<typeof sponsorInput>,
): Read<
	{ tierId: string; name: string; url: string | null; logoPath: string | null },
	SponsorField
> {
	const name = tidy(input.name);
	if (!name)
		return { ok: false, field: "name", message: "Add the sponsor’s name." };
	if (name.length > SPONSOR_NAME_MAX)
		return {
			ok: false,
			field: "name",
			message: `Keep it to ${SPONSOR_NAME_MAX} characters.`,
		};
	let url: string | null = null;
	if (input.url.trim()) {
		const link = normalizeLink("website", input.url);
		if (!link.ok)
			return {
				ok: false,
				field: "url",
				message: "Use a web address, like acme.com.",
			};
		url = link.url;
	}
	if (input.logoPath !== null && !isSponsorLogoPath(eventId, input.logoPath))
		return {
			ok: false,
			field: "logoPath",
			message: "Upload the logo again.",
		};
	return {
		ok: true,
		value: { tierId: input.tierId, name, url, logoPath: input.logoPath },
	};
}

/** What a sponsor's link shows: the site's name, without https:// or www. */
export function sponsorLinkLabel(url: string): string {
	try {
		const { hostname } = new URL(url);
		return hostname.replace(/^www\./, "");
	} catch {
		return url;
	}
}
