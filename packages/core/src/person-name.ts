/**
 * A person's name as a guest or the team types it: on the registration form,
 * Invite guest, Edit submission, an import, a transfer and a team booking.
 *
 * It is printed on passes and certificates, so it has to be a name, not a
 * sentence: 50 characters at most, no links, emails or phone numbers, and
 * none of the symbols a sentence uses. Hyphens, apostrophes, full stops and
 * commas stay ("K. Rajesh", "Mary-Ann O'Brien"), and so does any script.
 *
 * Names stored before this rule (up to 120, as the database still allows)
 * stay valid: editing a guest without changing their name passes.
 */

export const PERSON_NAME_MAX = 50;
/** From here the form shows how many characters are left. */
export const PERSON_NAME_NOTICE = 40;

/** A phone number's worth of digits; a name has none, or a few ("Henry 8"). */
const DIGITS_MAX = 3;

const LINK = /https?:|www\.|\.(com|in|org|net|io|co|me|app|xyz)\b/i;
const SYMBOLS = /[!?:;<>{}[\]|\\/=+*#$%^~`"_@]/;

/** Spaces, tabs and line breaks squeezed to one space, ends trimmed. */
export function cleanName(name: string): string {
	return name.replace(/\s+/g, " ").trim();
}

/** What is wrong with a name, or null. Checks the cleaned name. */
export function nameProblem(raw: string): string | null {
	const name = cleanName(raw);
	if (name === "" || !/\p{L}/u.test(name)) return "Enter a name.";
	if (Array.from(name).length > PERSON_NAME_MAX)
		return `Keep the name to ${PERSON_NAME_MAX} characters or fewer.`;
	if (name.includes("@") || LINK.test(name))
		return "Enter just a name, without links or email addresses.";
	if ((name.match(/\p{Nd}/gu) ?? []).length > DIGITS_MAX)
		return "Enter just a name, without a phone number.";
	if (SYMBOLS.test(name)) return "A name can't have symbols like ! ? : or #.";
	return null;
}
