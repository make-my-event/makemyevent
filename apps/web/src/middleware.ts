import type { NextRequest } from "next/server";
import {
	rememberWorkspace,
	setWorkspaceCookie,
} from "./app/dashboard/workspace-cookie";
import { updateSession } from "./lib/supabase/middleware";

export async function middleware(request: NextRequest) {
	// Back to the workspace last opened. A redirect, before the session is
	// read: the page it lands on comes back through here and is checked then.
	const workspace = rememberWorkspace(request);
	if (workspace && "redirect" in workspace) return workspace.redirect;
	const startedAt = performance.now();
	const response = await updateSession(request);
	// Where the time goes (see lib/timing.ts): the session check here, before
	// any page code runs.
	console.info(
		JSON.stringify({
			event: "timing",
			step: "middleware.session",
			ms: Math.round((performance.now() - startedAt) * 10) / 10,
			request: request.headers.get("x-vercel-id"),
		}),
	);
	// Remembered only for a page that is shown, not one sent to sign in.
	if (workspace && response.status < 300)
		setWorkspaceCookie(response, workspace.remember);
	return response;
}

export const config = {
	// Everything except static files and images.
	matcher: [
		"/((?!_next/static|_next/image|favicon.ico|manifest.json|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|html|txt)$).*)",
	],
};
