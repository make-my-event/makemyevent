import { type NextRequest, NextResponse } from "next/server";
import { parseHost } from "./types";

/**
 * The workspace a person last opened, so /dashboard opens on it again rather
 * than always on Personal. Its value is what ?host= carried: an
 * organization's slug or an inviting host's id. Personal is no cookie at all.
 *
 * Only a hint for where to land. The list still checks the workspace is one
 * of theirs, and shows Personal when it isn't (an organization left or
 * deleted since).
 */
const COOKIE = "dashboard-workspace";

/**
 * For the middleware, on a request for /dashboard itself (not Attending):
 * - ?host=me: forget, and land on a plain /dashboard.
 * - ?host={workspace}: remember it.
 * - no ?host=: go back to the remembered one, if any.
 * Prefetches are left alone: a link merely shown must not change it.
 */
export function rememberWorkspace(
	request: NextRequest,
): { redirect: NextResponse } | { remember: string | null } | null {
	const { pathname, searchParams } = request.nextUrl;
	if (pathname !== "/dashboard") return null;
	if (request.method !== "GET" && request.method !== "HEAD") return null;
	if (
		request.headers.get("next-router-prefetch") ||
		request.headers.get("purpose") === "prefetch"
	)
		return null;

	const asked = searchParams.get("host");
	if (asked === "me") {
		const url = request.nextUrl.clone();
		url.searchParams.delete("host");
		const response = NextResponse.redirect(url, 307);
		response.cookies.delete({ name: COOKIE, path: "/dashboard" });
		return { redirect: response };
	}
	if (asked !== null) return { remember: parseHost(asked) };

	const saved = parseHost(request.cookies.get(COOKIE)?.value);
	if (!saved) return null;
	const url = request.nextUrl.clone();
	url.searchParams.set("host", saved);
	return { redirect: NextResponse.redirect(url, 307) };
}

/** Writes (or, for something unreadable, clears) the remembered workspace. */
export function setWorkspaceCookie(
	response: NextResponse,
	host: string | null,
): void {
	if (!host) {
		response.cookies.delete({ name: COOKIE, path: "/dashboard" });
		return;
	}
	response.cookies.set(COOKIE, host, {
		httpOnly: true,
		sameSite: "lax",
		secure: process.env.NODE_ENV === "production",
		path: "/dashboard",
		maxAge: 60 * 60 * 24 * 365,
	});
}
