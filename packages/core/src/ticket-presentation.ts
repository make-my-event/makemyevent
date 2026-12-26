import { z } from "zod";
import { PAID_PRICE_MAX_MINOR, rupeesToMinor } from "./fees.ts";
import type { Answer, FieldOption, FormField } from "./form.ts";

/**
 * How a ticket is presented on the event page, and which guests see it
 * (scratch/ticket-presentation-plan.md):
 *   label       a short tag beside the name, with a dot in one of the five
 *               data colours (design-spec.md series-1 … series-5)
 *   category    the heading it is listed under
 *   regular     the price before the offer, crossed out beside the price
 *   showAfter   listed once another ticket is sold out or closed
 *   showIf      listed for guests whose answer to one choice question is
 *               any of / none of some options
 *
 * Checked the same way in the browser and on the server; the database
 * holds the same rules (20270101090000_ticket_presentation).
 */

export const LABEL_MAX = 24;
export const CATEGORY_MAX = 40;
/** The data colours a label's dot may take; null is no dot. */
export const LABEL_TONES = [1, 2, 3, 4, 5] as const;
export type LabelTone = (typeof LABEL_TONES)[number];
export const SHOW_IF_OPS = ["any_of", "none_of"] as const;
export type ShowIfOp = (typeof SHOW_IF_OPS)[number];
export const SHOW_IF_VALUES_MAX = 50;
/** The question kinds a ticket can be shown by. */
export const TICKET_QUESTION_KINDS = [
	"select",
	"radio",
	"checkboxes",
	"yes_no",
] as const;

/** As the editor sends it: text as typed, choices as picked. */
export const presentationInput = z.object({
	label: z.string().max(200),
	labelTone: z.number().int().min(1).max(5).nullable(),
	category: z.string().max(200),
	/** Show a regular price, crossed out; the rupees as typed. */
	regularOn: z.boolean(),
	regularPrice: z.string().max(20),
	/** Another ticket of the event, or null. */
	showAfterTicketId: z.string().uuid().nullable(),
	showIf: z
		.object({
			fieldId: z.string().uuid(),
			op: z.enum(SHOW_IF_OPS),
			values: z.array(z.string().min(1).max(100)).max(SHOW_IF_VALUES_MAX),
		})
		.nullable(),
});
export type PresentationInput = z.infer<typeof presentationInput>;

export type PresentationField =
	| "label"
	| "category"
	| "regularPrice"
	| "showAfter"
	| "showIf";

export type PresentationValues = {
	label: string | null;
	labelTone: LabelTone | null;
	category: string | null;
	regularPriceMinor: bigint | null;
	showAfterTicketId: string | null;
	showIfFieldId: string | null;
	showIfOp: ShowIfOp | null;
	showIfValues: string[];
};

type Checked =
	| { ok: true; values: PresentationValues }
	| { ok: false; field: PresentationField; message: string };

/** What a check needs to know about the rest of the event. */
export type PresentationContext = {
	/** This ticket's id; null while it is being created. */
	ticketId: string | null;
	/** Its selling price in paise; 0 is free. */
	priceMinor: bigint;
	/** Every other ticket of the event, with the one each waits for. */
	tickets: readonly { id: string; showAfterTicketId: string | null }[];
	/** The event's form, as stored. */
	fields: readonly FormField[];
	/** The question other tickets are already shown by, if any. */
	questionInUse: string | null;
};

/** One space between words, none at the ends. */
function tidy(text: string): string {
	return text.trim().replace(/\s+/g, " ");
}

/** The values a guest's answer to a question can be: option ids, or yes/no. */
export function questionValues(
	field: Pick<FormField, "kind" | "settings">,
): string[] {
	if (field.kind === "yes_no") return ["yes", "no"];
	return (field.settings.options ?? []).map((o: FieldOption) => o.id);
}

/** A question tickets can be shown by: a choice asked of everyone. */
export function canShowTicketsBy(
	field: Pick<FormField, "kind" | "core" | "showIf">,
): boolean {
	return (
		field.core === null &&
		field.showIf === null &&
		(TICKET_QUESTION_KINDS as readonly string[]).includes(field.kind)
	);
}

/**
 * Whether making `ticketId` wait for `after` would close a ring: following
 * each ticket's release from `after` comes back to it.
 */
export function releaseLoops(
	ticketId: string | null,
	after: string,
	tickets: readonly { id: string; showAfterTicketId: string | null }[],
): boolean {
	if (ticketId === null) return false;
	const next = new Map(tickets.map((t) => [t.id, t.showAfterTicketId]));
	const seen = new Set<string>();
	let step: string | null = after;
	while (step !== null && !seen.has(step)) {
		if (step === ticketId) return true;
		seen.add(step);
		step = next.get(step) ?? null;
	}
	return false;
}

export function checkPresentation(
	input: PresentationInput,
	context: PresentationContext,
): Checked {
	const fail = (field: PresentationField, message: string): Checked => ({
		ok: false,
		field,
		message,
	});

	const label = tidy(input.label);
	if (label.length > LABEL_MAX)
		return fail("label", `A label is at most ${LABEL_MAX} characters.`);
	const category = tidy(input.category);
	if (category.length > CATEGORY_MAX)
		return fail(
			"category",
			`A category is at most ${CATEGORY_MAX} characters.`,
		);

	let regularPriceMinor: bigint | null = null;
	if (input.regularOn) {
		if (context.priceMinor <= 0n)
			return fail(
				"regularPrice",
				"Only a paid ticket can show a regular price.",
			);
		regularPriceMinor = rupeesToMinor(input.regularPrice);
		if (regularPriceMinor === null)
			return fail("regularPrice", "Enter an amount in rupees, like 500.");
		if (regularPriceMinor <= context.priceMinor)
			return fail("regularPrice", "Make it more than the ticket's price.");
		if (regularPriceMinor > PAID_PRICE_MAX_MINOR)
			return fail("regularPrice", "That is more than a ticket can cost.");
	}

	const after = input.showAfterTicketId;
	if (after !== null) {
		if (after === context.ticketId)
			return fail("showAfter", "Choose another ticket.");
		if (!context.tickets.some((t) => t.id === after))
			return fail("showAfter", "Choose one of this event's tickets.");
		if (releaseLoops(context.ticketId, after, context.tickets))
			return fail(
				"showAfter",
				"That ticket already waits for this one. Choose another.",
			);
	}

	let showIf: { fieldId: string; op: ShowIfOp; values: string[] } | null = null;
	if (input.showIf !== null) {
		const { fieldId, op } = input.showIf;
		const field = context.fields.find((f) => f.id === fieldId);
		if (!field) return fail("showIf", "Choose a question on the form.");
		if (!canShowTicketsBy(field))
			return fail(
				"showIf",
				"Choose a choice or yes/no question that every guest is asked.",
			);
		if (context.questionInUse !== null && context.questionInUse !== fieldId)
			return fail(
				"showIf",
				"Other tickets are shown by a different question. Every ticket on an event uses the same one.",
			);
		const allowed = new Set(questionValues(field));
		const values = [...new Set(input.showIf.values)];
		if (values.length === 0)
			return fail("showIf", "Choose at least one answer.");
		if (values.some((v) => !allowed.has(v)))
			return fail("showIf", "Choose from the question's answers.");
		showIf = { fieldId, op, values };
	}

	return {
		ok: true,
		values: {
			label: label || null,
			labelTone: label ? ((input.labelTone as LabelTone | null) ?? null) : null,
			category: category || null,
			regularPriceMinor,
			showAfterTicketId: after,
			showIfFieldId: showIf?.fieldId ?? null,
			showIfOp: showIf?.op ?? null,
			showIfValues: showIf?.values ?? [],
		},
	};
}

/**
 * The offer as a whole percentage off the regular price, rounded down so it
 * is never overstated; null when there is no saving to show.
 */
export function percentOff(
	regularMinor: bigint | null,
	priceMinor: bigint,
): number | null {
	if (regularMinor === null || regularMinor <= priceMinor || regularMinor <= 0n)
		return null;
	const off = Number(((regularMinor - priceMinor) * 100n) / regularMinor);
	return off >= 1 ? off : null;
}

/**
 * Whether a guest sees a ticket now:
 *   * a release, once the ticket it waits for is sold out or closed (a
 *     ticket that is gone, or itself not yet listed, keeps it waiting);
 *   * an answer rule, once the question is answered and the answer is any
 *     of (or none of) its values. Unanswered, the ticket waits.
 * The server asks the same before registering.
 */
export function ticketShown(
	ticket: {
		showAfterTicketId: string | null;
		showIfOp: ShowIfOp | string | null;
		showIfValues: readonly string[] | null;
	},
	releasedBy: (ticketId: string) => boolean,
	answer: Answer | undefined,
): boolean {
	if (
		ticket.showAfterTicketId !== null &&
		!releasedBy(ticket.showAfterTicketId)
	)
		return false;
	if (ticket.showIfOp !== null) {
		const picked =
			typeof answer === "string"
				? [answer]
				: Array.isArray(answer)
					? answer
					: [];
		if (picked.length === 0 || (picked.length === 1 && picked[0] === ""))
			return false;
		const values = new Set(ticket.showIfValues ?? []);
		const hit = picked.some((p) => values.has(p));
		return ticket.showIfOp === "none_of" ? !hit : hit;
	}
	return true;
}

/**
 * Tickets in their order, gathered under their categories: tickets with no
 * category first, then each category where its first ticket stands.
 */
export function groupByCategory<T extends { category: string | null }>(
	tickets: readonly T[],
): { category: string | null; tickets: T[] }[] {
	const groups = new Map<string | null, T[]>();
	groups.set(null, []);
	for (const t of tickets) {
		const key = t.category ?? null;
		const list = groups.get(key);
		if (list) list.push(t);
		else groups.set(key, [t]);
	}
	return [...groups]
		.filter(([, list]) => list.length > 0)
		.map(([category, list]) => ({ category, tickets: list }));
}
