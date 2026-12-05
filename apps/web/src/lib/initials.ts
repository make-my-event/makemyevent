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

/**
 * Up to two letters for an organization with no logo: the first letter or
 * digit of its first and last words, so "[Test] Kochi Guild" gives "TG".
 */
export function monogram(name: string): string {
	const firsts = name
		.split(/\s+/)
		.map((word) => word.match(/[\p{L}\p{N}]/u)?.[0])
		.filter((letter): letter is string => Boolean(letter));
	const letters =
		firsts.length > 1 ? `${firsts[0]}${firsts.at(-1)}` : (firsts[0] ?? "");
	return letters.toLocaleUpperCase();
}
