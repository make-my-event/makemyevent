const isProduction = process.env.NODE_ENV === "production";

/** @type {import('next').NextConfig} */
const nextConfig = {
	reactStrictMode: true,
	poweredByHeader: false,
	// Workspace packages ship TypeScript source; Next compiles them with the app.
	transpilePackages: ["@makemyevent/core", "@makemyevent/db"],
	// The browser keeps a page it has shown for 30 seconds, so going back to
	// a dashboard tab is instant instead of loading again. A save (a server
	// action's revalidatePath, or router.refresh) clears it at once, and the
	// live pages refresh themselves. "static" is a page loaded in full ahead
	// of a click (components/hover-link.tsx): kept as briefly, not the
	// default five minutes, so it is never older than a visited one.
	experimental: {
		staleTimes: { dynamic: 30, static: 30 },
	},
	// The pass email reads the logo from public/ when it sends (guests/passes.ts):
	// public/ is served, not bundled, so the server functions get a copy.
	outputFileTracingIncludes: {
		"/dashboard/[event]/guests": ["./public/makemyevent-symbol-164x180.png"],
	},
	// Lets a second build or CI run sit beside a running dev server without sharing its output folder.
	distDir: process.env.NEXT_DIST_DIR || ".next",
	async headers() {
		const security = [
			{ key: "X-Content-Type-Options", value: "nosniff" },
			{ key: "X-Frame-Options", value: "DENY" },
			{ key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
			// The camera is this site's own: the door scanner reads passes with
			// it. Allowed on every page, not just Scan QR, because the policy
			// is the loaded document's: moving to Scan QR from another page in
			// the app keeps that page's policy, and a camera blocked there
			// fails with no prompt. Other sites, and any frame, stay blocked,
			// and the browser still asks the person before it starts.
			{
				key: "Permissions-Policy",
				value:
					"camera=(self), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()",
			},
			// Keeps this site in its own process, out of reach of cross-origin attacks.
			{ key: "Cross-Origin-Opener-Policy", value: "same-origin" },
			{ key: "Cross-Origin-Resource-Policy", value: "same-origin" },
			{ key: "X-DNS-Prefetch-Control", value: "off" },
		];
		if (isProduction) {
			security.push({
				key: "Strict-Transport-Security",
				value: "max-age=63072000; includeSubDomains; preload",
			});
		}
		// public/ is served with no caching by default, so these stable paths
		// are revalidated on every navigation. They are brand artwork and the
		// manifest: they change rarely, and a stale one for a day is harmless.
		// Anything the build fingerprints is served from /_next/static, which
		// is already immutable for a year.
		const publicAssets = [
			{
				key: "Cache-Control",
				value: "public, max-age=86400, stale-while-revalidate=604800",
			},
		];
		// A guest's ticket page: its address is the ticket. Never passed on to
		// another site, never kept by a cache, never in a search index.
		const ticketPage = [
			{ key: "Referrer-Policy", value: "no-referrer" },
			{ key: "Cache-Control", value: "private, no-store" },
			{ key: "X-Robots-Tag", value: "noindex, nofollow" },
		];
		return [
			{ source: "/:path*", headers: security },
			{ source: "/t/:token", headers: ticketPage },
			{
				source: "/:file(icon\\.svg|favicon\\.ico|manifest\\.json)",
				headers: publicAssets,
			},
			{
				source: "/:file(makemyevent-symbol-[^/]+)",
				headers: publicAssets,
			},
		];
	},
	// Addresses of the site before this one, still in Google's index and in
	// old links. Each goes to the page that replaced it rather than a 404.
	// The paths are on the reserved list (packages/core organizations.ts),
	// so no organization can ever own them.
	async redirects() {
		return [
			{ source: "/login", destination: "/signin", permanent: true },
			{ source: "/privacy", destination: "/privacy-policy", permanent: true },
			{ source: "/terms", destination: "/terms-of-service", permanent: true },
		];
	},
};

export default nextConfig;
