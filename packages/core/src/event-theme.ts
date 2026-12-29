import { z } from "zod";

/**
 * Event page colour (design-spec.md, Event page colour): an organizer's own
 * colour, or a linear or radial gradient of two, turned into readable
 * colour for their public event page. The pick is stored as it was made
 * (20270110090000_event_theme); everything here runs when the page renders,
 * so the page never shows a colour this file didn't check.
 */

export const THEME_FILLS = ["solid", "linear", "radial"] as const;
export type ThemeFill = (typeof THEME_FILLS)[number];

export type EventTheme = {
	fill: ThemeFill;
	/** #rrggbb, lower case. */
	color: string;
	/** The gradient's second colour; null for a solid fill. */
	color2: string | null;
	/** Degrees, for a linear gradient; null otherwise. */
	angle: number | null;
};

const hex = z
	.string()
	.trim()
	.transform((v) => (v.startsWith("#") ? v : `#${v}`).toLowerCase())
	.pipe(
		z.string().regex(/^#[0-9a-f]{6}$/, "Enter a colour code like #1F7A4D."),
	);

/**
 * What the editor sends: "default" for no colour, or a fill with its
 * colours. Turned into the four columns, each null when unused, so what is
 * stored always passes the database's events_theme_ok.
 */
export const eventThemeInput = z
	.object({
		fill: z.enum(["default", ...THEME_FILLS]),
		color: z.string().optional(),
		color2: z.string().optional(),
		angle: z.number().int().optional(),
	})
	.transform((v, ctx) => {
		if (v.fill === "default") return null;
		const color = hex.safeParse(v.color ?? "");
		if (!color.success) {
			ctx.addIssue({
				code: "custom",
				message: "Enter a colour code like #1F7A4D.",
			});
			return z.NEVER;
		}
		if (v.fill === "solid")
			return { fill: v.fill, color: color.data, color2: null, angle: null };
		const color2 = hex.safeParse(v.color2 ?? "");
		if (!color2.success) {
			ctx.addIssue({
				code: "custom",
				message: "Enter the gradient’s second colour, like #0B7285.",
			});
			return z.NEVER;
		}
		if (v.fill === "radial")
			return {
				fill: v.fill,
				color: color.data,
				color2: color2.data,
				angle: null,
			};
		const angle = (((v.angle ?? 135) % 360) + 360) % 360;
		return { fill: v.fill, color: color.data, color2: color2.data, angle };
	}) satisfies z.ZodType<EventTheme | null, unknown>;

/** The stored columns, read back; anything off is the default page. */
export function themeFromColumns(row: {
	themeFill: string | null;
	themeColor: string | null;
	themeColor2: string | null;
	themeAngle: number | null;
}): EventTheme | null {
	if (!row.themeFill) return null;
	const read = eventThemeInput.safeParse({
		fill: row.themeFill,
		color: row.themeColor ?? undefined,
		color2: row.themeColor2 ?? undefined,
		angle: row.themeAngle ?? undefined,
	});
	return read.success ? read.data : null;
}

// ---- Colour maths: sRGB, OKLCH, WCAG contrast ------------------------------

type Rgb = [number, number, number];

const toLinear = (c: number) =>
	c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
const toGamma = (c: number) =>
	c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;

function hexToRgb(value: string): Rgb {
	const h = value.replace("#", "");
	return [0, 2, 4].map(
		(i) => Number.parseInt(h.slice(i, i + 2), 16) / 255,
	) as Rgb;
}

function rgbToHex(rgb: Rgb): string {
	return `#${rgb
		.map((c) =>
			Math.round(Math.min(1, Math.max(0, c)) * 255)
				.toString(16)
				.padStart(2, "0"),
		)
		.join("")}`;
}

/** [lightness 0–1, chroma, hue in degrees]. */
export function toOklch(value: string): [number, number, number] {
	const [r, g, b] = hexToRgb(value).map(toLinear) as Rgb;
	const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
	const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
	const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
	const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
	const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
	const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
	return [
		L,
		Math.hypot(A, B),
		((Math.atan2(B, A) * 180) / Math.PI + 360) % 360,
	];
}

function oklchToLinear(L: number, C: number, H: number): Rgb {
	const a = C * Math.cos((H * Math.PI) / 180);
	const b = C * Math.sin((H * Math.PI) / 180);
	const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
	const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
	const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
	return [
		4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
		-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
		-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
	];
}

const fits = (rgb: Rgb) => rgb.every((c) => c >= -1e-4 && c <= 1 + 1e-4);

/** OKLCH to #rrggbb, giving up chroma (never hue or lightness) to fit sRGB. */
export function fromOklch(L: number, C: number, H: number): string {
	let rgb = oklchToLinear(L, C, H);
	if (!fits(rgb)) {
		let lo = 0;
		let hi = C;
		for (let i = 0; i < 24; i++) {
			const mid = (lo + hi) / 2;
			if (fits(oklchToLinear(L, mid, H))) lo = mid;
			else hi = mid;
		}
		rgb = oklchToLinear(L, lo, H);
	}
	return rgbToHex(rgb.map(toGamma) as Rgb);
}

const luminance = (value: string) => {
	const [r, g, b] = hexToRgb(value).map(toLinear) as Rgb;
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** WCAG 2 contrast ratio, 1–21. */
export function contrast(a: string, b: string): number {
	const x = luminance(a);
	const y = luminance(b);
	return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

// ---- The theme ------------------------------------------------------------

export type ThemeMode = "light" | "dark";

/** design-spec.md's values the theme is measured against. */
const BASE = {
	light: { paper: "#f7f6f2", ink: "#1b1a18" },
	dark: { paper: "#131211", ink: "#e6e4de" },
} as const;

/** The tints (design-spec.md, Event page colour): [light L, dark L, chroma at most]. */
const TINTS = {
	wash: [0.95, 0.19, 0.025],
	surface: [0.975, 0.226, 0.03],
	tint: [0.93, 0.28, 0.03],
	perforation: [0.87, 0.32, 0.025],
	stampTint: [0.94, 0.27, 0.05],
} as const;

/** Text must read at this against the card, and under a button. */
export const THEME_CONTRAST = 4.5;

export type ThemeColour = {
	/** What the organizer picked. */
	picked: string;
	/** What the page shows. */
	shown: string;
	/** Shown differs from picked, to stay readable. */
	adjusted: boolean;
};

export type ThemeVariables = Record<`--${string}`, string>;

export type ThemeResult = {
	light: ThemeVariables;
	dark: ThemeVariables;
	/** Per colour and mode, for the editor's note. */
	colours: { light: ThemeColour[]; dark: ThemeColour[] };
};

function tone(
	H: number,
	C: number,
	mode: ThemeMode,
	[light, dark, cap]: readonly number[],
) {
	return fromOklch(
		mode === "light" ? (light as number) : (dark as number),
		Math.min(C, cap as number),
		H,
	);
}

/**
 * The colour moved in lightness, keeping its hue, until it reads at 4.5:1
 * on the card and under the button's text (paper): darker in light mode,
 * lighter in dark.
 */
function readable(
	picked: string,
	mode: ThemeMode,
	surface: string,
): ThemeColour {
	const [L0, C, H] = toOklch(picked);
	const text = BASE[mode].paper;
	const step = mode === "light" ? -0.005 : 0.005;
	let L = L0;
	let shown = picked;
	for (let i = 0; i < 400; i++) {
		shown = i === 0 ? picked : fromOklch(L, C, H);
		if (
			contrast(shown, surface) >= THEME_CONTRAST &&
			contrast(shown, text) >= THEME_CONTRAST
		)
			break;
		L = Math.min(1, Math.max(0, L + step));
	}
	return { picked, shown, adjusted: shown !== picked };
}

function gradient(theme: EventTheme, a: string, b: string): string {
	if (theme.fill === "linear")
		return `linear-gradient(${theme.angle ?? 135}deg, ${a}, ${b})`;
	if (theme.fill === "radial")
		return `radial-gradient(circle at 30% 20%, ${a}, ${b})`;
	return a;
}

function modeVariables(theme: EventTheme, mode: ThemeMode) {
	const [, C1, H1] = toOklch(theme.color);
	const surface = tone(H1, C1, mode, TINTS.surface);
	const first = readable(theme.color, mode, surface);
	const second = theme.color2 ? readable(theme.color2, mode, surface) : null;
	const wash1 = tone(H1, C1, mode, TINTS.wash);
	let wash = wash1;
	if (theme.color2) {
		const [, C2, H2] = toOklch(theme.color2);
		wash = gradient(theme, wash1, tone(H2, C2, mode, TINTS.wash));
	}
	const stamp = first.shown;
	const { ink, paper } = BASE[mode];
	const variables: ThemeVariables = {
		"--stamp": stamp,
		"--stamp-fill": second ? gradient(theme, stamp, second.shown) : stamp,
		// The main button's hover and press, gradient or not.
		"--stamp-fill-hover": second
			? gradient(
					theme,
					`color-mix(in srgb, ${ink} 10%, ${stamp})`,
					`color-mix(in srgb, ${ink} 10%, ${second.shown})`,
				)
			: `color-mix(in srgb, ${ink} 10%, ${stamp})`,
		"--stamp-fill-pressed": second
			? gradient(
					theme,
					`color-mix(in srgb, ${ink} 20%, ${stamp})`,
					`color-mix(in srgb, ${ink} 20%, ${second.shown})`,
				)
			: `color-mix(in srgb, ${ink} 20%, ${stamp})`,
		"--stamp-tint": tone(H1, C1, mode, TINTS.stampTint),
		"--page-fill": wash,
		"--surface": surface,
		"--tint": tone(H1, C1, mode, TINTS.tint),
		"--perforation": tone(H1, C1, mode, TINTS.perforation),
		// Defined from those at the root in globals.css: a custom property
		// resolves where it is declared, so these are declared again here.
		"--stamp-hover": `color-mix(in srgb, ${ink} 10%, ${stamp})`,
		"--stamp-pressed": `color-mix(in srgb, ${ink} 20%, ${stamp})`,
		"--backdrop-glow": `color-mix(in srgb, ${stamp} ${mode === "light" ? 14 : 10}%, transparent)`,
		"--card-light":
			mode === "light"
				? `color-mix(in srgb, ${surface} 90%, transparent)`
				: `color-mix(in srgb, ${ink} 7%, transparent)`,
		"--raise-fill":
			mode === "light" ? surface : `color-mix(in srgb, ${ink} 10%, ${surface})`,
		"--raise-light":
			mode === "light"
				? `color-mix(in srgb, ${surface} 90%, transparent)`
				: `color-mix(in srgb, ${ink} 16%, transparent)`,
		"--sunk-fill": mode === "light" ? paper : "var(--tint)",
	};
	return { variables, colours: second ? [first, second] : [first] };
}

/**
 * The mode's own text and paper, for showing a mode other than the one the
 * viewer is in (the editor's preview shows both side by side).
 */
export function themeModeBase(mode: ThemeMode): ThemeVariables {
	const { ink, paper } = BASE[mode];
	return {
		"--ink": ink,
		"--paper": paper,
		"--muted": `color-mix(in srgb, ${ink} 65%, ${paper})`,
	};
}

/** The page's colours for a theme, in both modes; null for the default page. */
export function eventTheme(theme: EventTheme | null): ThemeResult | null {
	if (!theme) return null;
	const light = modeVariables(theme, "light");
	const dark = modeVariables(theme, "dark");
	return {
		light: light.variables,
		dark: dark.variables,
		colours: { light: light.colours, dark: dark.colours },
	};
}

/**
 * The stylesheet for a page: `scope` gets the light colours, `.dark scope`
 * the dark ones. Every value is built here from checked #rrggbb codes and
 * fixed words, never from what was sent, so it is safe inside <style>.
 */
export function eventThemeCss(theme: EventTheme | null, scope: string): string {
	const result = eventTheme(theme);
	if (!result) return "";
	const block = (vars: ThemeVariables) =>
		Object.entries(vars)
			.map(([k, v]) => `${k}:${v};`)
			.join("");
	return `${scope}{${block(result.light)}}.dark ${scope}{${block(result.dark)}}`;
}

/**
 * A colour for "Match poster": the poster's most vivid hue, from its RGBA
 * pixels (any size; 64×64 is plenty). Greys, near-black and near-white are
 * left out, and vivid colours outweigh large dull areas, so a dark poster
 * with a violet title gives the violet. Null when the poster has no colour.
 */
export function posterColour(rgba: ArrayLike<number>): string | null {
	const bins = Array.from({ length: 24 }, () => ({
		w: 0,
		L: 0,
		C: 0,
		a: 0,
		b: 0,
	}));
	for (let i = 0; i + 3 < rgba.length; i += 4) {
		if ((rgba[i + 3] as number) < 128) continue;
		const hex = rgbToHex([
			(rgba[i] as number) / 255,
			(rgba[i + 1] as number) / 255,
			(rgba[i + 2] as number) / 255,
		]);
		const [L, C, H] = toOklch(hex);
		if (C < 0.06 || L < 0.35 || L > 0.95) continue;
		const bin = bins[Math.floor(H / 15) % 24];
		if (!bin) continue;
		const w = C * C * C * L;
		bin.w += w;
		bin.L += L * w;
		bin.C += C * w;
		bin.a += Math.cos((H * Math.PI) / 180) * w;
		bin.b += Math.sin((H * Math.PI) / 180) * w;
	}
	const best = bins.reduce((p, q) => (q.w > p.w ? q : p));
	if (!best.w) return null;
	const H = ((Math.atan2(best.b, best.a) * 180) / Math.PI + 360) % 360;
	return fromOklch(best.L / best.w, best.C / best.w, H);
}
