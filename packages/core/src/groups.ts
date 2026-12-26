import { z } from "zod";

/**
 * Group Guests (20270103090000_group_guests): an event's guests split into
 * groups, placed for the team, evenly. The database holds every rule; these
 * mirror its limits so a form can say what's wrong before saving.
 */

export const GROUPS_MIN = 2;
export const GROUPS_MAX = 50;
export const GROUP_NAME_MAX = 40;

/** When a guest is placed: as they check in, or as they register. */
export const GROUP_MODES = ["check_in", "register"] as const;
export type GroupMode = (typeof GROUP_MODES)[number];

export function groupModeOf(stored: string): GroupMode {
	return stored === "register" ? "register" : "check_in";
}

/** A group with no name of its own: "Group 1" for the first (position 0). */
export function defaultGroupName(position: number): string {
	return `Group ${position + 1}`;
}

export function groupName(group: { position: number; name: string | null }) {
	return group.name ?? defaultGroupName(group.position);
}

export const groupSetup = z.object({
	enabled: z.boolean(),
	mode: z.enum(GROUP_MODES),
	/** In order; an empty name is the default one. */
	names: z.array(z.string().max(200)).min(GROUPS_MIN).max(GROUPS_MAX),
});
export type GroupSetup = z.infer<typeof groupSetup>;

/**
 * What's wrong with the names, as the form says it: one message per group
 * (by index), or none. Trimmed, as the database stores them.
 */
export function groupNameProblems(names: readonly string[]): (string | null)[] {
	const seen = new Map<string, number>();
	return names.map((raw, index) => {
		const name = raw.trim();
		if (name === "") return null;
		if (name.length > GROUP_NAME_MAX)
			return `Up to ${GROUP_NAME_MAX} characters.`;
		const key = name.toLowerCase();
		const first = seen.get(key);
		if (first !== undefined)
			return `Same as group ${first + 1}. Give each group its own name.`;
		seen.set(key, index);
		return null;
	});
}

/** The names resized to a new count: kept as typed, new ones empty. */
export function resizeGroupNames(names: readonly string[], count: number) {
	const size = Math.min(GROUPS_MAX, Math.max(GROUPS_MIN, Math.trunc(count)));
	return Array.from({ length: size }, (_, i) => names[i] ?? "");
}
