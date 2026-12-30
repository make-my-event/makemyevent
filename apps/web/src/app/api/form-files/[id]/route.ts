import { recordId } from "@makemyevent/core";
import { asUser } from "@/lib/db";
import { downloadLink } from "@/lib/form-files";
import { limited, tooMany } from "@/lib/rate-limit";
import { getCurrentUser } from "@/lib/supabase/identity";
import { refuse } from "../shared";

/**
 * GET: opens a guest's file for the event's team, from the guest panel.
 * The database decides who may: the row is visible only to those who
 * manage the event (owner, admins, organizers), under row-level security.
 * Answers with a redirect to a download link that lasts five minutes.
 */
type Params = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Params) {
	const { id } = await params;
	if (!recordId.safeParse(id).success) return refuse(404, "File not found.");
	const user = await getCurrentUser();
	if (!user) return refuse(401, "Sign in to open this file.");
	const slow = await limited("form.file_open", {});
	if (slow) return tooMany(slow);

	const file = await asUser(user, (tx) =>
		tx.formUpload.findFirst({
			where: { id, status: "ready" },
			select: { path: true, name: true, type: true },
		}),
	);
	if (!file) return refuse(404, "File not found, or it isn’t yours to open.");
	const link = await downloadLink(file.path, file.name, file.type);
	return new Response(null, {
		status: 303,
		headers: {
			Location: link,
			"Cache-Control": "no-store",
			"Referrer-Policy": "no-referrer",
		},
	});
}
