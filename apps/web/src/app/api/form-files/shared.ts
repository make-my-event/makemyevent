import "server-only";
import type { Person } from "@makemyevent/db";
import { env } from "@/lib/env";
import { getCurrentUser } from "@/lib/supabase/identity";

/** A JSON error the file field shows as it is. */
export function refuse(status: number, message: string): Response {
	return Response.json(
		{ error: message },
		{ status, headers: { "Cache-Control": "no-store" } },
	);
}

/** Same-site only: a page on another site cannot post here as the guest. */
export function fromThisSite(request: Request): boolean {
	return request.headers.get("origin") === new URL(env.appUrl).origin;
}

/** Who is asking: signed in, or a visitor (null), as registering allows. */
export async function asking(): Promise<Person | null> {
	const user = await getCurrentUser();
	return user
		? { id: user.id, aal: user.aal, hasAuthenticator: user.hasAuthenticator }
		: null;
}

/** What the database refused, in words for the guest. */
export function uploadRefusal(error: unknown): string | null {
	const text = error instanceof Error ? error.message : String(error);
	if (/upload: type/.test(text))
		return "This question doesn’t take that kind of file.";
	if (/upload: too big/.test(text))
		return "That file is over this question’s size limit.";
	if (/upload: unavailable/.test(text))
		return "This form isn’t taking files just now. Reload the page and try again.";
	if (/upload: bad input/.test(text))
		return "That file didn’t come through. Try again.";
	return null;
}
