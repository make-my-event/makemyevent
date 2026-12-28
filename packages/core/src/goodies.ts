import { z } from "zod";
import type { ScanKind } from "./scan.ts";
import { recordId } from "./team.ts";

/**
 * Goodies (20270107090000_goodies): things handed out on the day. The
 * database holds every rule; this reads the organizer's form the same way,
 * so it can say which field is wrong before saving.
 */

export const GOODIE_NAME_MAX = 40;
export const GOODIE_EACH_MAX = 20;
export const GOODIE_STOCK_MAX = 100_000;
/** Plenty for any event; a bound on one list. */
export const GOODIES_MAX = 50;

export const goodieInput = z.object({
	name: z.string().max(200),
	/** How many each guest gets, as typed. */
	eachCount: z.string().max(10),
	/** Total units, as typed; "" for unlimited. */
	stock: z.string().max(12),
	eachDay: z.boolean(),
	allTickets: z.boolean(),
	ticketIds: z.array(recordId).max(100),
});

export type GoodieForm = z.infer<typeof goodieInput>;

export type Goodie = {
	name: string;
	eachCount: number;
	stock: number | null;
	eachDay: boolean;
	allTickets: boolean;
	ticketIds: string[];
};

type Read =
	| { ok: true; value: Goodie }
	| { ok: false; field: keyof GoodieForm; message: string };

function whole(text: string): number | null {
	const t = text.trim();
	return /^\d{1,7}$/.test(t) ? Number(t) : null;
}

export function readGoodie(form: GoodieForm): Read {
	const name = form.name.trim().replace(/\s+/g, " ");
	if (name.length === 0)
		return { ok: false, field: "name", message: "Give it a name." };
	if (name.length > GOODIE_NAME_MAX)
		return {
			ok: false,
			field: "name",
			message: `Keep the name to ${GOODIE_NAME_MAX} characters.`,
		};
	const each = whole(form.eachCount);
	if (each === null || each < 1 || each > GOODIE_EACH_MAX)
		return {
			ok: false,
			field: "eachCount",
			message: `Each guest gets 1 to ${GOODIE_EACH_MAX}.`,
		};
	let stock: number | null = null;
	if (form.stock.trim() !== "") {
		stock = whole(form.stock);
		if (stock === null || stock < 1 || stock > GOODIE_STOCK_MAX)
			return {
				ok: false,
				field: "stock",
				message: `Stock is 1 to ${GOODIE_STOCK_MAX.toLocaleString("en-IN")}, or leave it empty for no limit.`,
			};
		if (stock < each)
			return {
				ok: false,
				field: "stock",
				message: `Stock is less than one guest's ${each}.`,
			};
	}
	const ticketIds = [...new Set(form.ticketIds)];
	if (!form.allTickets && ticketIds.length === 0)
		return {
			ok: false,
			field: "ticketIds",
			message: "Choose at least one ticket.",
		};
	return {
		ok: true,
		value: {
			name,
			eachCount: each,
			stock,
			eachDay: form.eachDay,
			allTickets: form.allTickets,
			ticketIds: form.allTickets ? [] : ticketIds,
		},
	};
}

/** "2 × T-shirt", or "T-shirt" for one. */
export function goodieAmount(name: string, units: number): string {
	return units === 1 ? name : `${units} × ${name}`;
}

/** What the scanner says when staff hand an item out. */
export const GIVE_OUTCOMES = [
	"given",
	"already",
	"not_in",
	"not_for_ticket",
	"none_left",
	"not_running",
	"not_confirmed",
	"retired",
	"unknown",
	"other_event",
	"reissued",
] as const;

export type GiveOutcome = (typeof GIVE_OUTCOMES)[number];

/**
 * Given: good news. Already: a second look. Not checked in: waits for staff
 * (Check in and give, or Not now). The rest: stop.
 */
export function giveKind(outcome: GiveOutcome): ScanKind {
	if (outcome === "given") return "admit";
	if (outcome === "already") return "again";
	if (outcome === "not_in") return "hold";
	return "stop";
}

/** The line under the title, for a refusal or a wait. */
export const GIVE_WORDS: Record<GiveOutcome, string> = {
	given: "",
	already: "",
	not_in: "They haven't checked in. Check them in first, then give it.",
	not_for_ticket: "Their ticket doesn't include this.",
	none_left: "All of it has been handed out.",
	not_running: "The event doesn't run today.",
	not_confirmed: "Their ticket is cancelled or still on the waiting list.",
	retired: "An organizer took this off the scanner. Pick another.",
	unknown:
		"This isn't a ticket for this event. Check the code, or send them to the help desk.",
	other_event: "This ticket is for a different event.",
	reissued: "This pass was reissued. Ask for the newest email from the event.",
};

/** The big words: "Give 2 × T-shirt", "Already got T-shirt", "None left". */
export function giveTitle(
	outcome: GiveOutcome,
	item: string,
	units: number,
): string {
	switch (outcome) {
		case "given":
			return `Give ${goodieAmount(item, units)}`;
		case "already":
			return `Already got ${item}`;
		case "not_in":
			return "Not checked in";
		case "not_for_ticket":
			return "Not for their ticket";
		case "none_left":
			return `No ${item} left`;
		case "not_running":
			return "Not today";
		case "not_confirmed":
			return "Not valid";
		case "retired":
			return "Not handed out now";
		case "other_event":
			return "Wrong event";
		case "reissued":
			return "Old code";
		default:
			return "Not a ticket";
	}
}
