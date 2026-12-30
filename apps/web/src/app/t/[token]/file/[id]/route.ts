import { recordId } from "@makemyevent/core";
import { asVisitor } from "@/lib/db";
import { downloadLink } from "@/lib/form-files";
import { masterKey, readView } from "@/lib/pass-token";
import { limited, tooMany } from "@/lib/rate-limit";

/**
 * GET: a guest opens a file they sent, from their ticket page. Their signed
 * link names the registration; the database gives back only the files that
 * registration holds (app.guest_uploads). Redirects to a download link that
 * lasts five minutes.
 */
type Params = { params: Promise<{ token: string; id: string }> };

function notFound() {
	return new Response("File not found.", {
		status: 404,
		headers: { "Cache-Control": "no-store" },
	});
}

export async function GET(_request: Request, { params }: Params) {
	const { token, id } = await params;
	const master = masterKey();
	const claims = master ? readView(master, decodeURIComponent(token)) : null;
	if (!claims || !recordId.safeParse(id).success) return notFound();
	const slow = await limited("form.file_open", {});
	if (slow) return tooMany(slow);

	const rows = await asVisitor(
		(tx) => tx.$queryRaw<
			{ id: string; name: string; type: string; path: string }[]
		>`
			SELECT id, name, type, path
			  FROM app.guest_uploads(${claims.registrationId}::uuid, ${claims.eventId}::uuid)`,
	);
	const file = rows.find((row) => row.id === id);
	if (!file) return notFound();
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
