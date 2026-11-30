/**
 * An event poster is one of Instagram's two post shapes, kept as uploaded:
 *
 *   square    1:1, 1080 × 1080
 *   portrait  4:5, 1080 × 1350
 *
 * Nothing records which in the database: the stored file says so in its
 * name (events/{id}/poster-sq-{uuid} for a square, poster-{uuid} for a
 * portrait, which every poster before squares was). Pages read the shape
 * from the path, so a frame has the poster's own proportions before the
 * image loads, and nothing is cropped to fit.
 */

export type PosterShape = "square" | "portrait";

/** Wider than this (width ÷ height) is kept square; narrower becomes 4:5. */
export const SQUARE_FROM = 0.9;

export const POSTER_SIZES: Record<
	PosterShape,
	{ large: [number, number]; small: [number, number] }
> = {
	square: { large: [1080, 1080], small: [540, 540] },
	portrait: { large: [1080, 1350], small: [540, 675] },
};

/** The start of a square poster's file name. */
export const SQUARE_PREFIX = "poster-sq-";

export function posterShape(pathOrUrl: string): PosterShape {
	const name = pathOrUrl.slice(pathOrUrl.lastIndexOf("/") + 1);
	return name.startsWith(SQUARE_PREFIX) ? "square" : "portrait";
}

export function shapeOfSize(width: number, height: number): PosterShape {
	return height > 0 && width / height >= SQUARE_FROM ? "square" : "portrait";
}
