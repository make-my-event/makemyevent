import { z } from "zod";
import type { Tx } from "@makemyevent/db";
import { asUser, asVisitor } from "@/lib/db";
import { claimedType } from "@/lib/file-sniff";
import { uploadAddress } from "@/lib/form-files";
import { limited, tooMany } from "@/lib/rate-limit";
import { asking, fromThisSite, refuse, uploadRefusal } from "./shared";

/**
 * POST: a guest asks for a place to put one file for a form's file
 * question. The database decides (app.start_form_upload): the event is
 * taking registrations, the question is a live file question of it, and
 * the stated type and size are allowed. Answers with the upload's id and a
 * one-time address in the private bucket that the browser PUTs the file to.
 *
 * The file itself never passes through here: Vercel takes at most 4.5 MB a
 * request, and a question allows up to 10. What the browser says about the
 * file is only a first filter; ./check reads the stored bytes.
 */
const input = z.object({
	event: z.uuid(),
	field: z.uuid(),
	name: z.string().trim().min(1).max(255),
	mime: z.string().max(100),
	bytes: z
		.number()
		.int()
		.min(1)
		.max(10 * 1048576),
});

export async function POST(request: Request): Promise<Response> {
	if (!fromThisSite(request))
		return refuse(403, "Requests must come from this site.");
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return refuse(400, "That file didn’t come through. Try again.");
	}
	const parsed = input.safeParse(body);
	if (!parsed.success) {
		const tooBig = parsed.error.issues.some((i) => i.path[0] === "bytes");
		return refuse(
			400,
			tooBig
				? "That file is over 10 MB."
				: "That file didn’t come through. Try again.",
		);
	}
	const type = claimedType(parsed.data.mime);
	if (!type) return refuse(415, "Use a PDF, or a JPG, PNG or WebP image.");

	const slow = await limited("form.upload", {});
	if (slow) return tooMany(slow);

	const person = await asking();
	const start = (tx: Tx) =>
		tx.$queryRaw<{ upload_id: string; upload_path: string }[]>`
			SELECT * FROM app.start_form_upload(
				${parsed.data.event}::uuid, ${parsed.data.field}::uuid,
				${parsed.data.name}, ${type}, ${parsed.data.bytes}::int
			)`;
	let row: { upload_id: string; upload_path: string } | undefined;
	try {
		[row] = await (person ? asUser(person, start) : asVisitor(start));
	} catch (error) {
		const said = uploadRefusal(error);
		if (said) return refuse(422, said);
		throw error;
	}
	if (!row) return refuse(422, "That file didn’t come through. Try again.");

	const url = await uploadAddress(row.upload_path);
	return Response.json(
		{ upload: row.upload_id, url },
		{ headers: { "Cache-Control": "no-store" } },
	);
}
