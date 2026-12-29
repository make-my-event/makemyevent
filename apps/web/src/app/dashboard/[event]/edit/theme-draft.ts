import type { EventTheme } from "@makemyevent/core";

/** The card's state: kept whole while "Default" is on, so a pick isn't lost. */
export type ThemeDraft = {
	fill: "default" | "solid" | "linear" | "radial";
	color: string;
	color2: string;
	angle: number;
};

/** What the page loads into the card: the stored theme, or a starting pick. */
export function themeDraft(theme: EventTheme | null): ThemeDraft {
	return {
		fill: theme?.fill ?? "default",
		color: theme?.color ?? "#1f7a4d",
		color2: theme?.color2 ?? "#0b7285",
		angle: theme?.angle ?? 135,
	};
}

export const sameTheme = (a: ThemeDraft, b: ThemeDraft) =>
	a.fill === b.fill &&
	(a.fill === "default" ||
		(a.color === b.color &&
			(a.fill === "solid" ||
				(a.color2 === b.color2 &&
					(a.fill === "radial" || a.angle === b.angle)))));
