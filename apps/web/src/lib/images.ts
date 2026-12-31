import "server-only";
import sharp from "sharp";
import { POSTER_SIZES, type PosterShape, shapeOfSize } from "./poster-shape";

/**
 * Turns an uploaded file into the images we store, or says why it cannot.
 *
 * Nothing the browser sends is trusted: not the file name, not its stated
 * type. The bytes are decoded, and only JPEG, PNG or WebP get through (no
 * SVG, which can carry scripts; no HEIC or TIFF, whose decoders have the
 * worst record). Every image is then re-encoded from its pixels, so a file
 * built to be two things at once comes out as one plain image, and camera
 * data such as location is dropped (sharp writes no metadata unless asked).
 */

/** Under the 4.5 MB body the host (Vercel) accepts, form parts included. */
export const UPLOAD_MAX_BYTES = 4 * 1024 * 1024;
/** Refuses decompression bombs: a small file that would unpack to gigabytes. */
const MAX_INPUT_PIXELS = 40_000_000;
const ALLOWED = new Set(["jpeg", "png", "webp"]);

export class ImageRejected extends Error {}

async function decode(input: Buffer, maxBytes = UPLOAD_MAX_BYTES) {
	if (input.byteLength === 0) throw new ImageRejected("That file is empty.");
	if (input.byteLength > maxBytes)
		throw new ImageRejected(
			`Use an image under ${Math.round(maxBytes / 1048576)} MB.`,
		);
	const image = sharp(input, {
		limitInputPixels: MAX_INPUT_PIXELS,
		failOn: "error",
		// First frame only, if it is animated.
		pages: 1,
	});
	let format: string | undefined;
	try {
		({ format } = await image.metadata());
	} catch {
		throw new ImageRejected("That file is not an image we can read.");
	}
	if (!format || !ALLOWED.has(format))
		throw new ImageRejected("Use a JPG, PNG or WebP image.");
	// Upright, as the camera meant it, before anything is cropped.
	return image.rotate();
}

export type Poster = { large: Buffer; small: Buffer; shape: PosterShape };

/**
 * A poster, in one of Instagram's two post shapes, as close to the upload
 * as it can be: square stays square (anything wider too), anything taller
 * becomes 4:5. Only an image of neither shape loses an edge, cropped around
 * its most eye-catching part, never stretched.
 */
export async function processPoster(input: Buffer): Promise<Poster> {
	const image = await decode(input);
	let shape: PosterShape;
	try {
		const { width = 0, height = 0, orientation = 1 } = await image.metadata();
		// EXIF orientations 5 to 8 are turned a quarter: width is height.
		shape =
			orientation >= 5
				? shapeOfSize(height, width)
				: shapeOfSize(width, height);
	} catch {
		throw new ImageRejected("That image could not be processed. Try another.");
	}
	const sizes = POSTER_SIZES[shape];
	const crop = ([width, height]: [number, number]) =>
		image
			.clone()
			.resize(width, height, { fit: "cover", position: "attention" })
			.webp({ quality: 82 })
			.toBuffer();
	try {
		const [large, small] = await Promise.all([
			crop(sizes.large),
			crop(sizes.small),
		]);
		return { large, small, shape };
	} catch {
		throw new ImageRejected("That image could not be processed. Try another.");
	}
}

/** A logo: square, 256 px, shown at a fraction of that. */
export async function processLogo(input: Buffer): Promise<Buffer> {
	const image = await decode(input);
	try {
		return await image
			.resize(256, 256, { fit: "cover", position: "centre" })
			.webp({ quality: 88 })
			.toBuffer();
	} catch {
		throw new ImageRejected("That image could not be processed. Try another.");
	}
}

/**
 * A partner or sponsor logo: kept in its own shape, wordmarks included, and
 * its transparency kept, within 480 × 240 (never enlarged). The public page
 * shows it no larger than 240 × 120.
 */
export async function processSponsorLogo(input: Buffer): Promise<Buffer> {
	const image = await decode(input);
	try {
		return await image
			.resize(480, 240, { fit: "inside", withoutEnlargement: true })
			.webp({ quality: 88, alphaQuality: 100 })
			.toBuffer();
	} catch {
		throw new ImageRejected("That image could not be processed. Try another.");
	}
}

/**
 * An image inside the About text: kept in its own shape, no larger than
 * 1600 px on its longer side (never enlarged).
 */
export async function processInline(input: Buffer): Promise<Buffer> {
	const image = await decode(input);
	try {
		return await image
			.resize(1600, 1600, { fit: "inside", withoutEnlargement: true })
			.webp({ quality: 82 })
			.toBuffer();
	} catch {
		throw new ImageRejected("That image could not be processed. Try another.");
	}
}

/**
 * A guest's image for a form's file question, up to `maxBytes` (the
 * question's limit; it came straight to storage, not through this server's
 * request size). Kept in its own shape, at most 2400 px on its longer side,
 * re-encoded so nothing but the picture survives: no location, no hidden
 * second file.
 */
export async function processFormImage(
	input: Buffer,
	maxBytes: number,
): Promise<Buffer> {
	const image = await decode(input, maxBytes);
	try {
		return await image
			.resize(2400, 2400, { fit: "inside", withoutEnlargement: true })
			.webp({ quality: 85 })
			.toBuffer();
	} catch {
		throw new ImageRejected("That image could not be processed. Try another.");
	}
}

/** An organizer's own pass artwork: twice the pass's 720 × 280, for sharp phones and print. */
export const PASS_ART_SIZE = [1440, 560] as const;

/**
 * An organizer's own pass artwork, at the pass's shape. One of that shape
 * is only resized; any other loses an edge, cropped around its most
 * eye-catching part, never stretched.
 */
export async function processPassArt(input: Buffer): Promise<Buffer> {
	const image = await decode(input);
	try {
		return await image
			.resize(PASS_ART_SIZE[0], PASS_ART_SIZE[1], {
				fit: "cover",
				position: "attention",
			})
			.webp({ quality: 85 })
			.toBuffer();
	} catch {
		throw new ImageRejected("That image could not be processed. Try another.");
	}
}

/** A certificate's design: up to A4 at 300 dpi on its longer side. */
export const CERT_DESIGN_MAX = 3508;
/** A signature, logo or seal placed on a certificate. */
export const CERT_PICTURE_MAX = 1200;

export type Sized = { body: Buffer; width: number; height: number };

/**
 * An organizer's own certificate design, kept in its own shape (never
 * cropped: the guest's details are placed on it after), no larger than
 * A4 at 300 dpi on its longer side and never enlarged. Its size is handed
 * back, as it sets the certificate's sheet.
 */
export async function processCertificateDesign(input: Buffer): Promise<Sized> {
	const image = await decode(input);
	let out: { data: Buffer; info: { width: number; height: number } };
	try {
		out = await image
			.resize(CERT_DESIGN_MAX, CERT_DESIGN_MAX, {
				fit: "inside",
				withoutEnlargement: true,
			})
			.flatten({ background: "#ffffff" })
			.webp({ quality: 88 })
			.toBuffer({ resolveWithObject: true });
	} catch {
		throw new ImageRejected("That image could not be processed. Try another.");
	}
	const { width, height } = out.info;
	if (Math.min(width, height) < 300)
		throw new ImageRejected(
			"That design is too small. Export it at 2480 px or wider.",
		);
	if (height > 4 * width || width > 4 * height)
		throw new ImageRejected(
			"Use a design no more than 4 times as long as it is wide.",
		);
	return { body: out.data, width, height };
}

/**
 * A signature, logo or seal for a certificate: its own shape, its
 * transparency kept, no larger than 1200 px on its longer side. Says whether
 * every pixel is solid, which would show as a box on the design.
 */
export async function processCertificatePicture(
	input: Buffer,
): Promise<Sized & { opaque: boolean }> {
	const image = await decode(input);
	try {
		const resized = image.resize(CERT_PICTURE_MAX, CERT_PICTURE_MAX, {
			fit: "inside",
			withoutEnlargement: true,
		});
		const [{ isOpaque }, out] = await Promise.all([
			resized.clone().stats(),
			resized
				.clone()
				.webp({ quality: 90, alphaQuality: 100 })
				.toBuffer({ resolveWithObject: true }),
		]);
		return {
			body: out.data,
			width: out.info.width,
			height: out.info.height,
			opaque: isOpaque,
		};
	} catch {
		throw new ImageRejected("That image could not be processed. Try another.");
	}
}
