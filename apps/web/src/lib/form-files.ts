import "server-only";
import { storageClient } from "./storage";

/**
 * Guests' files for a form's file question, in the private "form-files"
 * bucket (scripts/setup-storage.mjs). Nothing in it has a public address.
 *
 * A guest's browser writes one file through a one-time upload address made
 * here for that path alone, after the database has agreed to the upload
 * (app.start_form_upload). The file then counts for nothing until this
 * server has read it back and checked its bytes (app/api/form-files/check).
 * Opening one is through a link made here for a few minutes, as a download.
 *
 * The bucket is reached with the server's secret key, as the media bucket
 * is; what may happen is always decided first by the database, under the
 * person's own role.
 */
export const FORM_FILES_BUCKET = "form-files";

function bucket() {
	return storageClient().storage.from(FORM_FILES_BUCKET);
}

/** A one-time address the browser PUTs this one file to; it lasts two hours. */
export async function uploadAddress(path: string): Promise<string> {
	const { data, error } = await bucket().createSignedUploadUrl(path);
	if (error || !data) throw new Error(`upload address: ${error?.message}`);
	return data.signedUrl;
}

/**
 * The stored file, or null when there is none at the path or it is over
 * `maxBytes` (read no further than that).
 */
export async function readFormFile(
	path: string,
	maxBytes: number,
): Promise<Buffer | null> {
	const { data, error } = await bucket().download(path);
	if (error || !data) return null;
	if (data.size > maxBytes) return null;
	return Buffer.from(await data.arrayBuffer());
}

/** Stores a file the server made (a re-encoded image), never overwriting. */
export async function putFormFile(
	path: string,
	body: Buffer,
	contentType: string,
): Promise<void> {
	const { error } = await bucket().upload(path, body, {
		contentType,
		upsert: false,
		cacheControl: "0",
	});
	if (error) throw new Error(`form file: ${error.message}`);
}

/**
 * A link that downloads the file for five minutes, under the name the
 * guest gave it (an image ends .webp: it was re-encoded). Never shown
 * inline from our pages.
 */
export async function downloadLink(
	path: string,
	name: string,
	type: string,
): Promise<string> {
	const download =
		type === "image" ? `${name.replace(/\.[^.]*$/, "") || "image"}.webp` : name;
	const { data, error } = await bucket().createSignedUrl(path, 300, {
		download,
	});
	if (error || !data) throw new Error(`download link: ${error?.message}`);
	return data.signedUrl;
}

/** Removes files; a path already gone is fine. */
export async function removeFormFiles(paths: readonly string[]): Promise<void> {
	if (paths.length === 0) return;
	const { error } = await bucket().remove([...paths]);
	if (error) throw new Error(`form file remove: ${error.message}`);
}
