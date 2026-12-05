import { orgHandle } from "@makemyevent/core";
import { asUser } from "@/lib/db";
import { limited, tooMany } from "@/lib/rate-limit";
import { getCurrentUser } from "@/lib/supabase/identity";

/**
 * GET ?handle= — whether an organization handle is free, for the Create an
 * Organization page while someone types. A hint only: the database's unique
 * handle decides when the form is sent.
 *
 *   { available: true }
 *   { available: false, reason: "taken" | "invalid", message }
 */
export async function GET(request: Request) {
	const user = await getCurrentUser();
	if (!user) return Response.json({ error: "Sign in first." }, { status: 401 });

	const slow = await limited("org.handle", { user: user.id });
	if (slow) return tooMany(slow);

	const headers = { "Cache-Control": "no-store" };
	const parsed = orgHandle.safeParse(
		new URL(request.url).searchParams.get("handle") ?? "",
	);
	if (!parsed.success)
		return Response.json(
			{
				available: false,
				reason: "invalid",
				message: parsed.error.issues[0]?.message ?? "Try another slug.",
			},
			{ headers },
		);

	const taken = await asUser(user, (tx) =>
		tx.organization.findUnique({
			where: { handle: parsed.data },
			select: { id: true },
		}),
	);
	return Response.json(
		taken
			? {
					available: false,
					reason: "taken",
					message: "That slug is taken. Try another.",
				}
			: { available: true },
		{ headers },
	);
}
