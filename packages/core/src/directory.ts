import { z } from "zod";

/**
 * The public events directory's filters, as its address carries them:
 * /events?q=chess&format=in-person&page=2. One shape for the server, which
 * reads them to query, and the page's controls, which write them, so a
 * link can be shared and the back button walks through earlier choices.
 *
 * Read leniently: a value the page never writes (an old link, a typo, a
 * hand-edited address) falls back to its default rather than failing the
 * page. Defaults are left out of the address, so the plain /events is the
 * page most people see and share.
 */

export const DIRECTORY_PAGE_SIZE = 24;
export const DIRECTORY_QUERY_MAX = 100;
export const DIRECTORY_CITY_MAX = 100;
/** Past this, a page number is someone guessing, not paging. */
const PAGE_MAX = 1000;

export const DIRECTORY_TIMES = ["upcoming", "past"] as const;
export const DIRECTORY_RANGES = ["any", "weekend", "month"] as const;
export const DIRECTORY_FORMATS = ["all", "in-person", "online"] as const;
export const DIRECTORY_PRICES = ["all", "free", "paid"] as const;
export const DIRECTORY_SORTS = ["soonest", "newest"] as const;
export const DIRECTORY_VIEWS = ["grid", "compact"] as const;

export type DirectoryFilters = {
	/** Title, city, venue or host; trimmed, "" for none. */
	q: string;
	time: (typeof DIRECTORY_TIMES)[number];
	/** Only for upcoming events; past ones ignore it. */
	range: (typeof DIRECTORY_RANGES)[number];
	format: (typeof DIRECTORY_FORMATS)[number];
	price: (typeof DIRECTORY_PRICES)[number];
	/** A city as the directory lists it, "" for any. */
	city: string;
	sort: (typeof DIRECTORY_SORTS)[number];
	/** Leave out events with no place left. */
	available: boolean;
	view: (typeof DIRECTORY_VIEWS)[number];
	/** From 1. */
	page: number;
};

export const DIRECTORY_DEFAULTS: DirectoryFilters = {
	q: "",
	time: "upcoming",
	range: "any",
	format: "all",
	price: "all",
	city: "",
	sort: "soonest",
	available: false,
	view: "grid",
	page: 1,
};

type Raw = Record<string, string | string[] | undefined>;

const first = (value: string | string[] | undefined): string | undefined =>
	Array.isArray(value) ? value[0] : value;

function oneOf<T extends readonly string[]>(
	options: T,
	fallback: T[number],
): z.ZodType<T[number]> {
	return z
		.string()
		.optional()
		.transform((value) =>
			value !== undefined && (options as readonly string[]).includes(value)
				? (value as T[number])
				: fallback,
		);
}

/** Free text: spaces collapsed, cut to length, control characters dropped. */
const tidy = (max: number) =>
	z
		.string()
		.optional()
		.transform((value) =>
			(value ?? "")
				// biome-ignore lint/suspicious/noControlCharactersInRegex: removing them is the point
				.replace(/[\u0000-\u001f\u007f]/g, "")
				.replace(/\s+/g, " ")
				.trim()
				.slice(0, max),
		);

const schema = z.object({
	q: tidy(DIRECTORY_QUERY_MAX),
	time: oneOf(DIRECTORY_TIMES, DIRECTORY_DEFAULTS.time),
	range: oneOf(DIRECTORY_RANGES, DIRECTORY_DEFAULTS.range),
	format: oneOf(DIRECTORY_FORMATS, DIRECTORY_DEFAULTS.format),
	price: oneOf(DIRECTORY_PRICES, DIRECTORY_DEFAULTS.price),
	city: tidy(DIRECTORY_CITY_MAX),
	sort: oneOf(DIRECTORY_SORTS, DIRECTORY_DEFAULTS.sort),
	available: z
		.string()
		.optional()
		.transform((value) => value === "1"),
	view: oneOf(DIRECTORY_VIEWS, DIRECTORY_DEFAULTS.view),
	page: z
		.string()
		.optional()
		.transform((value) => {
			const n = value && /^\d{1,4}$/.test(value) ? Number(value) : 1;
			return Math.min(Math.max(n, 1), PAGE_MAX);
		}),
});

/** The filters in an address's query, each one its default when missing or unknown. */
export function readDirectoryFilters(raw: Raw): DirectoryFilters {
	const parsed = schema.parse({
		q: first(raw.q),
		time: first(raw.time),
		range: first(raw.range),
		format: first(raw.format),
		price: first(raw.price),
		city: first(raw.city),
		sort: first(raw.sort),
		available: first(raw.available),
		view: first(raw.view),
		page: first(raw.page),
	});
	// A range means "from now", so it has no meaning for past events.
	return parsed.time === "past" ? { ...parsed, range: "any" } : parsed;
}

/**
 * The query for these filters, defaults left out: "" for the plain page,
 * otherwise "?format=online&page=2". Keys in one fixed order, so the same
 * filters always make the same address.
 */
export function directoryQuery(filters: DirectoryFilters): string {
	const params = new URLSearchParams();
	const keys = [
		"q",
		"time",
		"range",
		"format",
		"price",
		"city",
		"sort",
		"available",
		"view",
		"page",
	] as const;
	for (const key of keys) {
		const value = filters[key];
		if (value === DIRECTORY_DEFAULTS[key]) continue;
		if (key === "range" && filters.time === "past") continue;
		params.set(key, typeof value === "boolean" ? "1" : String(value));
	}
	const text = params.toString();
	return text ? `?${text}` : "";
}

/** Whether anything narrows the list (the view and page don't). */
export function isFiltered(filters: DirectoryFilters): boolean {
	return (
		filters.q !== "" ||
		filters.range !== "any" ||
		filters.format !== "all" ||
		filters.price !== "all" ||
		filters.city !== "" ||
		filters.available
	);
}
