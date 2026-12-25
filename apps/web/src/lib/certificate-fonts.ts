import type { CertFont } from "@makemyevent/core";
import {
	Bricolage_Grotesque,
	Great_Vibes,
	IBM_Plex_Sans,
	IBM_Plex_Serif,
	Playfair_Display,
} from "next/font/google";

/**
 * The faces a certificate is printed in (design-spec.md, Certificate
 * colours), for the pages that draw one: the editor and the certificate's
 * own page. Not preloaded: only those pages use them. Regular and bold of
 * each, as a layer may be either; Great Vibes has one weight.
 */
const playfair = Playfair_Display({
	subsets: ["latin"],
	weight: ["400", "700"],
	display: "swap",
	preload: false,
});
const greatVibes = Great_Vibes({
	subsets: ["latin"],
	weight: ["400"],
	display: "swap",
	preload: false,
});
const plexSerif = IBM_Plex_Serif({
	subsets: ["latin"],
	weight: ["400", "700"],
	display: "swap",
	preload: false,
});
const plexSans = IBM_Plex_Sans({
	subsets: ["latin"],
	weight: ["400", "700"],
	display: "swap",
	preload: false,
});
const bricolage = Bricolage_Grotesque({
	subsets: ["latin"],
	weight: ["400", "700"],
	display: "swap",
	preload: false,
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
