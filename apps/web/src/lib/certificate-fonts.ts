import type { CertFont } from "@makemyevent/core";
import localFont from "next/font/local";

/**
 * The faces a certificate is printed in (design-spec.md, Certificate
 * colours), for the pages that draw one: the editor and the certificate's
 * own page. Not preloaded: only those pages use them. Regular and bold of
 * each, as a layer may be either; Great Vibes has one weight. The files live
 * in the repo (assets/fonts), so a build never downloads them.
 */
const playfair = localFont({
	src: [
		{ path: "../assets/fonts/playfair-display-400.woff2", weight: "400" },
		{ path: "../assets/fonts/playfair-display-700.woff2", weight: "700" },
	],
	display: "swap",
	preload: false,
	adjustFontFallback: "Times New Roman",
});
const greatVibes = localFont({
	src: "../assets/fonts/great-vibes-400.woff2",
	weight: "400",
	display: "swap",
	preload: false,
	adjustFontFallback: "Times New Roman",
});
const plexSerif = localFont({
	src: [
		{ path: "../assets/fonts/ibm-plex-serif-400.woff2", weight: "400" },
		{ path: "../assets/fonts/ibm-plex-serif-700.woff2", weight: "700" },
	],
	display: "swap",
	preload: false,
	adjustFontFallback: "Times New Roman",
});
const plexSans = localFont({
	src: [
		{ path: "../assets/fonts/ibm-plex-sans-400.woff2", weight: "400" },
		{ path: "../assets/fonts/ibm-plex-sans-700.woff2", weight: "700" },
	],
	display: "swap",
	preload: false,
	adjustFontFallback: "Arial",
});
const bricolage = localFont({
	src: [
		{ path: "../assets/fonts/bricolage-grotesque-400.woff2", weight: "400" },
		{ path: "../assets/fonts/bricolage-grotesque-700.woff2", weight: "700" },
	],
	display: "swap",
	preload: false,
	adjustFontFallback: "Arial",
});

const FACES = {
	"playfair-display": playfair,
	"great-vibes": greatVibes,
	"ibm-plex-serif": plexSerif,
	"ibm-plex-sans": plexSans,
	"bricolage-grotesque": bricolage,
} satisfies Record<CertFont, { style: { fontFamily: string } }>;

/** The CSS font-family of each face, for SVG text and for measuring it. */
export const CERT_FONT_FAMILY = Object.fromEntries(
	Object.entries(FACES).map(([key, face]) => [key, face.style.fontFamily]),
) as Record<CertFont, string>;

/** Put on an element above a certificate so its faces load. */
export const CERT_FONT_CLASSES = Object.values(FACES)
	.map((face) => face.className)
	.join(" ");
