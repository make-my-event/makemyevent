import type { Tx } from "@makemyevent/db";
import { z } from "zod";
import { asUser, asVisitor } from "@/lib/db";
import { sniffFile } from "@/lib/file-sniff";
import { putFormFile, readFormFile, removeFormFiles } from "@/lib/form-files";
import { ImageRejected, processFormImage } from "@/lib/images";
import { limited, tooMany } from "@/lib/rate-limit";
import { asking, fromThisSite, refuse, uploadRefusal } from "../shared";

/**
 * POST: after the browser has put a file in the private bucket, this reads
 * it back and decides what it is from its bytes, never its name or stated
 * type. A PDF is kept as it is. An image is decoded and re-encoded (camera
 * location and anything hidden in it are dropped), and the original goes.
 * Anything else is deleted. Only then does the database mark the upload
 * ready (app.finish_form_upload), checking the type and size against the
 * question once more.
 *
 * The upload's id is random and works once; the event id only says where
 * to look, and the database refuses a path outside the upload's own event.
 */
const MAX = 10 * 1048576;
const input = z.object({ event: z.uuid(), upload: z.uuid() });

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
	if (!parsed.success)
		return refuse(400, "That file didn’t come through. Try again.");

	const slow = await limited("form.upload_check", {});
	if (slow) return tooMany(slow);

	const { event, upload } = parsed.data;
	const raw = `${event}/${upload}`;
	const file = await readFormFile(raw, MAX);
	if (!file) {
		await removeFormFiles([raw]);
		return refuse(
			422,
			"That file didn’t arrive, or is over 10 MB. Try again with a smaller one.",
		);
	}

	const sniffed = sniffFile(file.subarray(0, 16));
	let kept = raw;
	let bytes = file.byteLength;
	if (!sniffed) {
		await removeFormFiles([raw]);
		return refuse(415, "That isn’t a PDF or an image. Choose another file.");
	}
	if (sniffed.type === "image") {
		let image: Buffer;
		try {
			image = await processFormImage(file, MAX);
		} catch (error) {
			await removeFormFiles([raw]);
			if (error instanceof ImageRejected) return refuse(415, error.message);
			throw error;
		}
		kept = `${raw}.webp`;
		await putFormFile(kept, image, "image/webp");
		await removeFormFiles([raw]);
		bytes = image.byteLength;
	}

	const person = await asking();
	const finish = (tx: Tx) =>
		tx.$executeRaw`
			SELECT app.finish_form_upload(
				${upload}::uuid, ${sniffed.type}, ${bytes}::int, ${kept}
			)`;
	try {
		await (person ? asUser(person, finish) : asVisitor(finish));
	} catch (error) {
		const said = uploadRefusal(error);
		if (!said) throw error;
		await removeFormFiles([kept]);
		return refuse(422, said);
	}
	return Response.json(
		{ upload, type: sniffed.type, bytes },
		{ headers: { "Cache-Control": "no-store" } },
	);
}
