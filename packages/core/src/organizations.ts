import { z } from "zod";

/**
 * Organizations: a club, community, institution or company that hosts
 * events under its own name, with a public page at makemyevent.org/{handle}.
 *
 * The limits here match the organizations table's checks
 * (20261209090000_organizations), so a value this accepts the database
 * accepts too.
 */

export const ORG_NAME_MAX = 80;
export const ORG_CITY_MAX = 80;
export const ORG_TAGLINE_MAX = 160;
export const ORG_HANDLE_MIN = 3;
export const ORG_HANDLE_MAX = 30;
/** Organizations one person may own; the database holds the same (app.org_cap). */
export const ORG_CAP = 5;

/** What kind of host it is; shown as a badge on its page. */
export const ORG_KINDS = [
	{ id: "community", label: "Community", hint: "Meetups and hobby groups" },
	{
		id: "college_club",
		label: "College club",
		hint: "Campus chapters and fests",
	},
	{
		id: "institution",
		label: "Institution",
		hint: "Colleges and universities",
	},
	{ id: "company", label: "Company", hint: "Brands and teams" },
	{ id: "other", label: "Other", hint: "Independent collectives" },
] as const;

export type OrgKind = (typeof ORG_KINDS)[number]["id"];

const KIND_IDS = ORG_KINDS.map((kind) => kind.id) as [OrgKind, ...OrgKind[]];

export function orgKindLabel(kind: string | null | undefined): string | null {
	return ORG_KINDS.find((item) => item.id === kind)?.label ?? null;
}

/**
 * Words a handle may not be, because the site's own pages live at
 * makemyevent.org/{word}, or will. The same list is in the database
 * (app.handle_reserved), and a test in apps/web fails when a new top-level
 * route is missing from it. Anything with a dot (robots.txt, icon.svg) can
 * never be a handle, so files need no entry.
 */
export const RESERVED_HANDLES: ReadonlySet<string> = new Set([
	// Routes today.
	"about",
	"account",
	"api",
	"auth",
	"compare",
	"contact",
	"dashboard",
	"event",
	"events",
	"orders",
	"pricing",
	"privacy-policy",
	"refund-policy",
	"signin",
	"social-card",
	"terms-of-service",
	"transfer",
	"use-cases",
	// Kept for pages the site is likely to need.
	"admin",
	"assets",
	"billing",
	"blog",
	"careers",
	"checkout",
	"docs",
	"explore",
	"help",
	"home",
	"legal",
	"login",
	"logout",
	"new",
	"org",
	"orgs",
	"organization",
	"organizations",
	"payments",
	"privacy",
	"search",
	"settings",
	"signout",
	"signup",
	"static",
	"status",
	"support",
	"terms",
	"tickets",
	"www",
	"makemyevent",
]);

const HANDLE_SHAPE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * A handle as someone types it: trimmed and lowercased, then held to the
 * shape the table checks for.
 */
export const orgHandle = z
	.string()
	.trim()
	.toLowerCase()
	.min(ORG_HANDLE_MIN, `Use at least ${ORG_HANDLE_MIN} characters.`)
	.max(ORG_HANDLE_MAX, `Keep it under ${ORG_HANDLE_MAX + 1} characters.`)
	.regex(
		HANDLE_SHAPE,
		"Use lowercase letters, numbers and single hyphens, like kochi-design-guild.",
	)
	.refine((value) => !RESERVED_HANDLES.has(value), {
		message: "That slug is reserved. Try another.",
	});

/**
 * A handle from a name: "Kochi Design Guild!" becomes "kochi-design-guild".
 * Empty when the name has too few Latin letters or digits to make one; the
 * person then types their own.
 */
export function handleFromName(name: string): string {
	const base = name
		.normalize("NFKD")
		.replace(/[̀-ͯ]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, ORG_HANDLE_MAX)
		.replace(/-+$/g, "");
	if (base.length < ORG_HANDLE_MIN) return "";
	return RESERVED_HANDLES.has(base) ? numberedHandle(base, 2) : base;
}

/** The handle to try on the nth attempt: base, base-2, base-3… */
export function numberedHandle(base: string, attempt: number): string {
	if (attempt <= 1) return base;
	const suffix = `-${attempt}`;
	return `${base.slice(0, ORG_HANDLE_MAX - suffix.length).replace(/-+$/g, "")}${suffix}`;
}

/** A form's empty choice ("" or nothing) as null. */
function blankToNull(value: unknown): unknown {
	return value === "" || value === undefined ? null : value;
}

/** An optional line of text: blank becomes null. */
function optionalText(max: number, message: string) {
	return z
		.string()
		.trim()
		.max(max, message)
		.transform((value) => (value ? value : null))
		.nullish()
		.transform((value) => value ?? null);
}

/**
 * The Create an Organization form. Only the name is required. `handleTyped`
 * says whether the person wrote the handle themselves: one filled in from
 * the name is numbered when taken (kochi-design-guild-2), while one they
 * typed is refused, so their chosen address never changes behind their back.
 */
export const createOrganizationInput = z.object({
	name: z
		.string()
		.trim()
		.min(1, "Give the organization a name.")
		.max(ORG_NAME_MAX, `Keep the name under ${ORG_NAME_MAX + 1} characters.`),
	handle: orgHandle,
	handleTyped: z.boolean(),
	kind: z.preprocess(
		blankToNull,
		z.enum(KIND_IDS, { error: "Choose a type from the list." }).nullable(),
	),
	city: optionalText(
		ORG_CITY_MAX,
		`Keep the location under ${ORG_CITY_MAX + 1} characters.`,
	),
	tagline: optionalText(
		ORG_TAGLINE_MAX,
		`Keep the tagline under ${ORG_TAGLINE_MAX + 1} characters.`,
	),
	parentId: z.preprocess(
		blankToNull,
		z.uuid("Choose a parent organization from the list.").nullable(),
	),
});

export type CreateOrganizationInput = z.infer<typeof createOrganizationInput>;

/**
 * Profile settings: the same fields as on create, less the address, which
 * is fixed once created. The social links are checked apart, by checkLinks
 * (links.ts), as an event's are.
 */
export const updateOrganizationInput = createOrganizationInput.omit({
	handle: true,
	handleTyped: true,
});

export type UpdateOrganizationInput = z.infer<typeof updateOrganizationInput>;
