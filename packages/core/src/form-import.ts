/**
 * Importing questions into the Form Builder: a list someone made in a
 * spreadsheet, or asked an AI tool for, read into questions the host checks
 * in a preview before any of them join the draft.
 *
 * One format, the template's columns, arriving three ways: a CSV file, a
 * Google Sheet (fetched as CSV), or text pasted into the box (cells copied
 * from a spreadsheet, or CSV an AI tool wrote). The header row says which
 * columns are which, so nothing about the format is guessed. Text with no
 * header we know is read as one question per line.
 *
 * Nothing here decides whether a question is valid: the preview puts the
 * questions into a copy of the form and asks formProblems, the same rules
 * Save and the server use.
 */

import {
	FIELD_KIND_INFO,
	type FieldKind,
	type FormField,
	FORM_LIMITS,
	hasOptions,
	newField,
	newOptionId,
} from "./form.ts";
import { parseCsv } from "./imports.ts";

export const QUESTION_IMPORT = {
	/** Characters: a 200-question list with options is far smaller. */
	text: 100_000,
	/** Rows read; a form holds 60 at most, so more is a mistake. */
	rows: 200,
} as const;

/** The template's header, in order. */
export const QUESTION_COLUMNS = [
	"Question",
	"Type",
	"Required",
	"Options",
	"Help text",
	"Placeholder",
] as const;

type Column =
	| "label"
	| "type"
	| "required"
	| "options"
	| "help"
	| "placeholder";

const fold = (text: string) =>
	text
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, " ")
		.trim();

const HEADERS: Record<Column, readonly string[]> = {
	label: [
		"question",
		"questions",
		"label",
		"question text",
		"field",
		"field name",
		"title",
	],
	type: [
		"type",
		"question type",
		"field type",
		"answer type",
		"kind",
		"format",
	],
	required: [
		"required",
		"mandatory",
		"compulsory",
		"is required",
		"required yes no",
	],
	options: ["options", "choices", "answer options", "answer choices", "values"],
	help: ["help text", "help", "description", "hint", "note", "notes"],
	placeholder: ["placeholder", "placeholder text", "example", "example answer"],
};

/**
 * Type names as people write them: ours (by label and by key), and the
 * names Google Forms, Typeform and spreadsheets use for the same thing.
 * A name that is not here is not guessed; the host picks the type.
 */
const TYPE_NAMES: Record<FieldKind, readonly string[]> = {
	short_text: [
		"short text",
		"short answer",
		"text",
		"single line",
		"single line text",
		"short",
	],
	long_text: [
		"long text",
		"paragraph",
		"long answer",
		"multi line",
		"multiline",
		"multi line text",
		"textarea",
		"long",
	],
	email: ["email", "email address", "e mail"],
	phone: [
		"phone",
		"phone number",
		"mobile",
		"mobile number",
		"telephone",
		"whatsapp",
	],
	number: ["number", "numeric", "integer"],
	select: ["dropdown", "drop down", "select", "single select"],
	radio: [
		"radio",
		"radio buttons",
		"multiple choice",
		"single choice",
		"choice",
	],
	checkboxes: [
		"checkboxes",
		"checkbox",
		"check boxes",
		"multi select",
		"multiple select",
		"multiple answers",
		"select all that apply",
	],
	yes_no: ["yes no", "yes or no", "boolean"],
	date: ["date"],
	url: ["website", "url", "link", "web link", "web address"],
	consent: ["consent", "agreement", "terms", "acceptance"],
	file: ["file upload", "file", "upload", "attachment"],
	heading: ["section heading", "heading", "section"],
};

const KIND_BY_NAME = new Map<string, FieldKind>();
for (const [kind, names] of Object.entries(TYPE_NAMES) as [
	FieldKind,
	readonly string[],
][]) {
	KIND_BY_NAME.set(fold(kind), kind);
	KIND_BY_NAME.set(fold(FIELD_KIND_INFO[kind].label), kind);
	for (const name of names) KIND_BY_NAME.set(fold(name), kind);
}

/** The kind a written type names, or null when it names none of ours. */
export function kindFromName(name: string): FieldKind | null {
	return KIND_BY_NAME.get(fold(name)) ?? null;
}

/** Wordings of the two questions every form already asks. */
const CORE_LABELS: Record<"name" | "email", readonly string[]> = {
	name: [
		"name",
		"full name",
		"your name",
		"your full name",
		"attendee name",
		"guest name",
	],
	email: [
		"email",
		"email address",
		"e mail",
		"email id",
		"your email",
		"your email address",
	],
};

export type ImportedQuestion = {
	/** Its line in what was read, counting a header as 1, for messages. */
	line: number;
	label: string;
	/** The type as written, to show beside an unknown one. */
	typeWritten: string;
	/** Null: no type, or one we don't have. The host picks before adding. */
	kind: FieldKind | null;
	required: boolean;
	options: string[];
	help: string;
	placeholder: string;
	/** Why it starts unticked, or null to add it. */
	skip: "core" | "existing" | "repeat" | null;
};

export type QuestionList =
	| {
			ok: true;
			/** False: no header we know, read as one question per line. */
			header: boolean;
			questions: ImportedQuestion[];
	  }
	| { ok: false; message: string };

const YES = new Set(["yes", "y", "true", "1", "required", "mandatory", "x"]);

/** Strips what an AI answer wraps a list in: code fences and markdown tables. */
function unwrap(text: string): string {
	const lines = text
		.replace(/^﻿/, "")
		.split(/\r\n|\n|\r/)
		.filter((line) => !/^\s*```/.test(line));
	const table = lines.filter((line) => line.trim() !== "");
	if (table.length > 0 && table.every((line) => /^\s*\|.*\|\s*$/.test(line)))
		return table
			.filter((line) => !/^\s*\|[\s:|-]+\|\s*$/.test(line))
			.map((line) =>
				line
					.trim()
					.slice(1, -1)
					.split("|")
					.map((cell) => cell.trim().replace(/<br\s*\/?>/gi, "\n"))
					.map((cell) =>
						/[\t"\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell,
					)
					.join("\t"),
			)
			.join("\n");
	return lines.join("\n");
}

/** Which column each header cell is, when the row is a header we know. */
function readHeader(cells: readonly string[]): Map<Column, number> | null {
	const at = new Map<Column, number>();
	cells.forEach((cell, index) => {
		const name = fold(cell);
		const column = (Object.keys(HEADERS) as Column[]).find((c) =>
			HEADERS[c].includes(name),
		);
		if (column && !at.has(column)) at.set(column, index);
	});
	return at.has("label") ? at : null;
}

/** Options split on | or line breaks, never commas: "Pune, Maharashtra" is one. */
function splitOptions(cell: string): string[] {
	return cell
		.split(/\||\r\n|\n|\r/)
		.map((option) => option.trim())
		.filter(Boolean);
}

/**
 * A row whose question had a comma nobody quoted, as AI tools often write
 * ("If yes, please mention…"): the question spills into the Type column and
 * pushes the rest along. When the row has cells to spare and its Type is no
 * type, but one a cell or two further on is, the question's pieces are
 * joined back and the row reads as written. Only when Type follows Question
 * directly, so a guess never moves an unrelated column.
 */
function mended(
	row: readonly string[],
	at: Map<Column, number>,
	width: number,
): readonly string[] {
	const label = at.get("label");
	const type = at.get("type");
	if (label === undefined || type !== label + 1) return row;
	if (kindFromName(row[type] ?? "") || !(row[type] ?? "").trim()) return row;
	for (let extra = 1; extra <= row.length - width; extra++) {
		if (!kindFromName(row[type + extra] ?? "")) continue;
		return [
			...row.slice(0, label),
			row.slice(label, type + extra).join(","),
			...row.slice(type + extra),
		];
	}
	return row;
}

/** A list's numbering and bullets: "1. ", "- ", "Q3: ". */
const NUMBERING = /^\s*(?:[-*•]|\d{1,3}[.)]|q\d{1,3}[.:)])\s+/i;

/**
 * Reads pasted text or a file's text into questions, marking those that
 * start unticked: one the form already asks (name, email, or the same
 * wording), and a wording that repeats inside the list.
 */
export function readQuestionList(
	input: string,
	form: readonly FormField[],
): QuestionList {
	if (input.length > QUESTION_IMPORT.text)
		return {
			ok: false,
			message: "That’s too long to import: up to about 100 KB.",
		};
	const text = unwrap(input);
	const firstLine = text.split("\n").find((line) => line.trim() !== "") ?? "";
	if (!firstLine)
		return { ok: false, message: "There are no questions in that." };
	const separator = firstLine.includes("\t") ? "\t" : ",";
	const table = parseCsv(text, separator);
	const at = readHeader(table[0] ?? []);

	let questions: Omit<ImportedQuestion, "skip">[];
	if (at) {
		const cell = (row: readonly string[], column: Column) => {
			const index = at.get(column);
			return index === undefined ? "" : (row[index] ?? "").trim();
		};
		const width = (table[0] ?? []).length;
		questions = table.slice(1).flatMap((raw, index) => {
			const row = separator === "," ? mended(raw, at, width) : raw;
			const label = cell(row, "label");
			if (!label) return [];
			const typeWritten = cell(row, "type");
			const kind = kindFromName(typeWritten);
			return [
				{
					line: index + 2,
					label,
					typeWritten,
					kind,
					required: kind !== "heading" && YES.has(fold(cell(row, "required"))),
					options: splitOptions(cell(row, "options")),
					help: cell(row, "help"),
					placeholder: cell(row, "placeholder"),
				},
			];
		});
	} else {
		// No header: each line one question, read whole (commas and all).
		questions = text.split("\n").flatMap((raw, index) => {
			const label = raw.replace(NUMBERING, "").trim();
			if (!label) return [];
			return [
				{
					line: index + 1,
					label,
					typeWritten: "",
					kind: "short_text" as const,
					required: false,
					options: [],
					help: "",
					placeholder: "",
				},
			];
		});
	}
	if (questions.length === 0)
		return { ok: false, message: "There are no questions in that." };
	if (questions.length > QUESTION_IMPORT.rows)
		return {
			ok: false,
			message: `That has ${questions.length} questions. Import up to ${QUESTION_IMPORT.rows} at a time; a form holds ${FORM_LIMITS.fields}.`,
		};

	const onForm = new Set(form.map((field) => fold(field.label)));
	const seen = new Set<string>();
	return {
		ok: true,
		header: at !== null,
		questions: questions.map((question) => {
			const key = fold(question.label);
			const core =
				(question.kind === null ||
					question.kind === "short_text" ||
					question.kind === "email") &&
				(CORE_LABELS.name.includes(key) || CORE_LABELS.email.includes(key));
			const skip = core
				? "core"
				: onForm.has(key)
					? "existing"
					: seen.has(key)
						? "repeat"
						: null;
			seen.add(key);
			return { ...question, skip };
		}),
	};
}

/**
 * A question as a new field: a new id, the kind's defaults, and what the
 * list gave it. Options only for kinds that have them, a placeholder only
 * for kinds that show one. The result is checked by formProblems like any
 * other draft, so nothing is trimmed to fit here.
 */
export function importedField(
	question: ImportedQuestion & { kind: FieldKind },
): FormField {
	const base = newField(question.kind);
	const info = FIELD_KIND_INFO[question.kind];
	return {
		...base,
		label: question.label,
		help: question.help,
		placeholder: info.placeholder ? question.placeholder : "",
		required: info.answers && question.required,
		settings: hasOptions(question.kind)
			? {
					...base.settings,
					options:
						question.options.length > 0
							? question.options.map((label) => ({ id: newOptionId(), label }))
							: (base.settings.options ?? []),
				}
			: base.settings,
	};
}

/** The template a host downloads, as CSV, with one example of each common shape. */
export function questionTemplate(): string[][] {
	return [
		[...QUESTION_COLUMNS],
		["College / University", "Short text", "yes", "", "", "e.g. IIT Madras"],
		["T-shirt size", "Dropdown", "yes", "S | M | L | XL", "", ""],
		[
			"Which sessions will you attend?",
			"Checkboxes",
			"no",
			"Keynote | Workshop | Panel",
			"Pick all that apply",
			"",
		],
		[
			"Why do you want to attend?",
			"Long text",
			"no",
			"",
			"A few lines is enough",
			"",
		],
		["I agree to the code of conduct", "Consent", "yes", "", "", ""],
	];
}

/** Type names the template and the AI prompt list, ours only. */
export const QUESTION_TYPE_NAMES: readonly string[] = (
	Object.keys(FIELD_KIND_INFO) as FieldKind[]
).map((kind) => FIELD_KIND_INFO[kind].label);

/**
 * A prompt the host copies into ChatGPT or another AI tool, so its answer
 * comes back in the template's format and pastes straight in.
 */
export function questionPrompt(eventTitle: string): string {
	const about = eventTitle.trim()
		? `for “${eventTitle.trim()}”`
		: "for my event";
	return [
		`Write the registration form questions ${about}.`,
		"",
		"Answer with only a CSV code block, no other text, with exactly this header:",
		QUESTION_COLUMNS.join(","),
		"",
		"Rules:",
		`- Type is one of: ${QUESTION_TYPE_NAMES.join(", ")}.`,
		"- Required is yes or no.",
		"- Options only for Dropdown, Radio and Checkboxes, separated by | (a vertical bar), never by commas.",
		"- Leave out name and email: the form already asks for them.",
		`- At most ${FORM_LIMITS.fields - 2} questions; keep each question under ${FORM_LIMITS.label} characters.`,
		'- Put any cell that contains a comma in double quotes, like "If yes, which ones?".',
	].join("\n");
}
