import { z } from "zod";
import type { FieldKind } from "./form";

/**
 * Door checks (20270104090000_door_checks): up to three form questions whose
 * answers door staff see when they scan a guest, and "Ask before letting
 * in". The database holds every rule; these mirror it so the form only
 * offers what it will accept.
 */

export const DOOR_CHECKS_MAX = 3;

/**
 * The kinds whose answers may show at the door. Never email, phone, a file,
 * consent or a heading: the queue can see the scanner.
 */
export const DOOR_CHECK_KINDS = [
	"short_text",
	"long_text",
	"number",
	"select",
	"radio",
	"checkboxes",
	"yes_no",
	"date",
] as const satisfies readonly FieldKind[];

export function isDoorCheckKind(kind: string): boolean {
	return (DOOR_CHECK_KINDS as readonly string[]).includes(kind);
}

/** A question that may show at the door: one of those kinds, not name or email. */
export function canShowAtDoor(field: {
	kind: string;
	core: string | null;
}): boolean {
	return field.core === null && isDoorCheckKind(field.kind);
}

export const doorChecksInput = z.object({
	/** In the order staff see them. */
	fields: z
		.array(z.uuid())
		.max(DOOR_CHECKS_MAX)
		.refine((ids) => new Set(ids).size === ids.length),
	confirm: z.boolean(),
});
export type DoorChecksInput = z.infer<typeof doorChecksInput>;

/** The longest answer the scanner shows; the rest is cut, so it reads at a glance. */
export const DOOR_ANSWER_MAX = 80;

/** An answer as the scanner shows it: cut short, or "Not answered". */
export function doorAnswer(text: string): string {
	const plain = text.replace(/\s+/g, " ").trim();
	if (!plain) return "Not answered";
	return plain.length > DOOR_ANSWER_MAX
		? `${plain.slice(0, DOOR_ANSWER_MAX - 1).trimEnd()}…`
		: plain;
}
