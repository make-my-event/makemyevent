/**
 * What a file is, from its first bytes: never from its name or the type a
 * browser claims. Only what a form's file question takes is recognised:
 * PDF, and the images we can re-encode (JPEG, PNG, WebP). Anything else,
 * HEIC, SVG and Office files included, is null.
 */
export type SniffedFile =
	| { type: "pdf"; mime: "application/pdf" }
	| { type: "image"; mime: "image/jpeg" | "image/png" | "image/webp" };

function startsWith(bytes: Uint8Array, magic: readonly number[], at = 0) {
	if (bytes.length < at + magic.length) return false;
	return magic.every((b, i) => bytes[at + i] === b);
}

const PDF = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
const JPEG = [0xff, 0xd8, 0xff];
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const RIFF = [0x52, 0x49, 0x46, 0x46];
const WEBP = [0x57, 0x45, 0x42, 0x50];

export function sniffFile(bytes: Uint8Array): SniffedFile | null {
	// A PDF must open with its header: readers forgive junk before it,
	// which is how files that are two things at once are built.
	if (startsWith(bytes, PDF)) return { type: "pdf", mime: "application/pdf" };
	if (startsWith(bytes, JPEG)) return { type: "image", mime: "image/jpeg" };
	if (startsWith(bytes, PNG)) return { type: "image", mime: "image/png" };
	if (startsWith(bytes, RIFF) && startsWith(bytes, WEBP, 8))
		return { type: "image", mime: "image/webp" };
	return null;
}

/** The kind a browser's stated type stands for, before the bytes are seen. */
export function claimedType(mime: string): "pdf" | "image" | null {
	if (mime === "application/pdf") return "pdf";
	if (mime === "image/jpeg" || mime === "image/png" || mime === "image/webp")
		return "image";
	return null;
}
