import { RootProvider } from "fumadocs-ui/provider/next";
import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { DOCS_ORIGIN, SITE_NAME } from "@/lib/shared";
import "./global.css";

// The web app's own font files (apps/web/src/assets/fonts), weights from
// design-spec.md: display 700; body 400, 500, 700; mono 400.
const display = localFont({
	src: "../../../web/src/assets/fonts/bricolage-grotesque-700.woff2",
	weight: "700",
	variable: "--face-display",
	display: "swap",
});

const body = localFont({
	src: [
		{
			path: "../../../web/src/assets/fonts/ibm-plex-sans-400.woff2",
			weight: "400",
		},
		{
			path: "../../../web/src/assets/fonts/ibm-plex-sans-500.woff2",
			weight: "500",
		},
		{
			path: "../../../web/src/assets/fonts/ibm-plex-sans-700.woff2",
			weight: "700",
		},
	],
	variable: "--face-body",
	display: "swap",
});

const mono = localFont({
	src: "../../../web/src/assets/fonts/ibm-plex-mono-400.woff2",
	weight: "400",
	variable: "--face-mono",
	display: "swap",
	preload: false,
});

export const metadata: Metadata = {
	metadataBase: new URL(DOCS_ORIGIN),
	title: { default: SITE_NAME, template: `%s — ${SITE_NAME}` },
	description:
		"How to run your event on MakeMyEvent: event pages, tickets, registration forms, check-in, refunds and payouts.",
	icons: { icon: [{ url: "/icon.svg", type: "image/svg+xml" }] },
};

export const viewport: Viewport = {
	themeColor: [
		{ media: "(prefers-color-scheme: light)", color: "#f7f6f2" },
		{ media: "(prefers-color-scheme: dark)", color: "#131211" },
	],
};

export default function Layout({ children }: LayoutProps<"/">) {
	return (
		<html
			lang="en"
			className={`${display.variable} ${body.variable} ${mono.variable}`}
			suppressHydrationWarning
		>
			<body className="flex min-h-screen flex-col">
				<RootProvider
					theme={{ storageKey: "makemyevent-theme" }}
					search={{ options: { api: "/api/search" } }}
				>
					{children}
				</RootProvider>
			</body>
		</html>
	);
}
