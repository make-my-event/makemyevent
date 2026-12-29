import { createMDX } from "fumadocs-mdx/next";

const withMDX = createMDX();

const isProduction = process.env.NODE_ENV === "production";

/** @type {import('next').NextConfig} */
const config = {
	reactStrictMode: true,
	poweredByHeader: false,
	distDir: process.env.NEXT_DIST_DIR || ".next",
	async headers() {
		// The same baseline as the web app (apps/web next.config.mjs). The
		// docs never need the camera or any other device.
		const security = [
			{ key: "X-Content-Type-Options", value: "nosniff" },
			{ key: "X-Frame-Options", value: "DENY" },
			{ key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
			{
				key: "Permissions-Policy",
				value:
					"camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()",
			},
			{ key: "Cross-Origin-Opener-Policy", value: "same-origin" },
			{ key: "Cross-Origin-Resource-Policy", value: "same-origin" },
		];
		if (isProduction) {
			security.push({
				key: "Strict-Transport-Security",
				value: "max-age=63072000; includeSubDomains; preload",
			});
		}
		return [{ source: "/:path*", headers: security }];
	},
	async rewrites() {
		// Every article as Markdown, at its own address plus .md, for people
		// and AI tools that want the text without the page around it.
		return [{ source: "/:path*.md", destination: "/llms.mdx/:path*.md" }];
	},
};

export default withMDX(config);
