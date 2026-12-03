/**
 * Letters for a person's avatar, drawn from their name and never from a
 * remote picture.
 */

/**
 * Up to two initials, as a reader sees them: the first character of the
 * first and last words, uppercased. Two words give two letters, one word
 * gives one.
 */
export function initials(name: string): string {
	const words = name.trim().split(/\s+/).filter(Boolean);
	const first = Array.from(words[0] ?? "?")[0] ?? "?";
	const last =
		words.length > 1 ? (Array.from(words.at(-1) ?? "")[0] ?? "") : "";
	return `${first}${last}`.toUpperCase();
}

/** One letter or digit for a small avatar: the name's first; "?" if none. */
export function initialOf(name: string): string {
	const first = name.trim().match(/[\p{L}\p{N}]/u)?.[0];
	return first ? first.toLocaleUpperCase() : "?";
}
