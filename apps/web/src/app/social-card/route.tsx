import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import { SOCIAL_CARD } from "@/lib/site";

/**
 * The share card for the public pages (lib/site.ts SOCIAL_CARD): drawn once
 * at build and served as a static PNG. Event pages carry their own poster.
 *
 * An image has no stylesheet, so the colours are written out here. They are
 * design-spec.md's light theme, and nothing else: paper, ink, stamp, and
 * perforation for the rule. The wordmark is the official artwork, unchanged.
 */
export const dynamic = "force-static";

const SPEC = {
	paper: "#F7F6F2",
	ink: "#1B1A18",
	stamp: "#1F7A4D",
	perforation: "#DAD6CC",
	// muted: 65% ink over paper, mixed by hand since there is no color-mix here.
	muted: "#686764",
} as const;

const HEADLINE = "Host the event. We handle the tickets.";
const LINE = "Event pages, registration, QR passes and check-in at the door.";
const FOOT = "Free for free events · www.makemyevent.org";

/**
 * The spec's faces, Bricolage Grotesque for the headline and IBM Plex Sans
 * for the rest, fetched only for the letters each one draws. If the build
 * cannot reach Google Fonts the card still renders, in the image library's
 * own sans.
 */
async function face(
	family: string,
	weight: number,
	text: string,
): Promise<ArrayBuffer | null> {
	try {
		const css = await fetch(
			`https://fonts.googleapis.com/css2?family=${family.replace(/ /g, "+")}:wght@${weight}&text=${encodeURIComponent(text)}`,
		).then((r) => r.text());
		const url = css.match(
			/src: url\((.+?)\) format\('(?:opentype|truetype)'\)/,
		)?.[1];
		if (!url) return null;
		return await fetch(url).then((r) => r.arrayBuffer());
	} catch {
		return null;
	}
}

export async function GET() {
	const [wordmark, display, body] = await Promise.all([
		readFile(join(process.cwd(), "src/assets/makemyevent-wordmark-light.svg")),
		face("Bricolage Grotesque", 700, HEADLINE),
		face("IBM Plex Sans", 400, LINE + FOOT),
	]);
	const fonts = [
		...(display
			? [{ name: "Display", data: display, weight: 700 as const }]
			: []),
		...(body ? [{ name: "Body", data: body, weight: 400 as const }] : []),
	];
	const wordmarkSrc = `data:image/svg+xml;base64,${wordmark.toString("base64")}`;

	return new ImageResponse(
		<div
			style={{
				width: "100%",
				height: "100%",
				display: "flex",
				flexDirection: "column",
				justifyContent: "space-between",
				padding: "72px 80px",
				background: SPEC.paper,
				...(body && { fontFamily: "Body" }),
				color: SPEC.ink,
				borderTop: `16px solid ${SPEC.stamp}`,
			}}
		>
			{/* biome-ignore lint/performance/noImgElement: rendered to a PNG by the image library, not a page */}
			<img src={wordmarkSrc} width={478} height={60} alt="" />
			<div style={{ display: "flex", flexDirection: "column" }}>
				<div
					style={{
						...(display && { fontFamily: "Display" }),
						fontSize: 72,
						fontWeight: 700,
						lineHeight: 1.1,
						letterSpacing: "-0.01em",
						maxWidth: 940,
					}}
				>
					{HEADLINE}
				</div>
				<div
					style={{
						marginTop: 24,
						fontSize: 32,
						lineHeight: 1.4,
						color: SPEC.muted,
					}}
				>
					{LINE}
				</div>
			</div>
			<div
				style={{
					display: "flex",
					paddingTop: 24,
					borderTop: `2px solid ${SPEC.perforation}`,
					fontSize: 26,
					color: SPEC.stamp,
				}}
			>
				{FOOT}
			</div>
		</div>,
		{
			width: SOCIAL_CARD.width,
			height: SOCIAL_CARD.height,
			...(fonts.length > 0 && { fonts }),
		},
	);
}
