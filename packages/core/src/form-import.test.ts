import assert from "node:assert/strict";
import { test } from "node:test";
import {
	type FormField,
	formProblems,
	newField,
	startingForm,
} from "./form.ts";
import {
	importedField,
	kindFromName,
	type ImportedQuestion,
	QUESTION_COLUMNS,
	questionPrompt,
	questionTemplate,
	readQuestionList,
} from "./form-import.ts";
import { csvLine, parseCsv } from "./imports.ts";

const form = startingForm();

function read(text: string, on: readonly FormField[] = form) {
	const list = readQuestionList(text, on);
	assert.ok(list.ok, list.ok ? "" : list.message);
	return list;
}

test("type names: ours, other tools', and nothing guessed", () => {
	assert.equal(kindFromName("Dropdown"), "select");
	assert.equal(kindFromName("short_text"), "short_text");
	assert.equal(kindFromName("Multiple choice"), "radio");
	assert.equal(kindFromName("Paragraph"), "long_text");
	assert.equal(kindFromName("checkbox"), "checkboxes");
	assert.equal(kindFromName("Yes/No"), "yes_no");
	assert.equal(kindFromName("File upload"), "file");
	assert.equal(kindFromName("Rating"), null);
	assert.equal(kindFromName("Time"), null);
	assert.equal(kindFromName(""), null);
});

test("a CSV with the template's header", () => {
	const list = read(
		'Question,Type,Required,Options,Help text,Placeholder\n"City, state",Short text,yes,,Where you live,e.g. Pune\nT-shirt size,Dropdown,no,"S | M, slim | L",,\n',
	);
	assert.equal(list.header, true);
	assert.equal(list.questions.length, 2);
	const [city, size] = list.questions;
	assert.equal(city?.label, "City, state");
	assert.equal(city?.kind, "short_text");
	assert.equal(city?.required, true);
	assert.equal(city?.help, "Where you live");
	assert.equal(city?.placeholder, "e.g. Pune");
	assert.equal(city?.line, 2);
	// Commas stay inside an option.
	assert.deepEqual(size?.options, ["S", "M, slim", "L"]);
});

test("cells copied from a spreadsheet, columns in any order", () => {
	const list = read(
		'Type\tQuestion\tChoices\nCheckboxes\tSessions\t"Keynote\nWorkshop"\nRating\tHow excited are you?\t\n',
	);
	const [sessions, rating] = list.questions;
	assert.equal(sessions?.kind, "checkboxes");
	assert.deepEqual(sessions?.options, ["Keynote", "Workshop"]);
	assert.equal(rating?.kind, null);
	assert.equal(rating?.typeWritten, "Rating");
});

test("an AI answer: code fences and markdown tables are unwrapped", () => {
	const fenced = read("```csv\nQuestion,Type\nCollege,Short text\n```\n");
	assert.deepEqual(
		fenced.questions.map((q) => q.label),
		["College"],
	);
	const table = read(
		"| Question | Type | Options |\n|---|---|---|\n| Size | Radio | S \\| M |\n| Diet | Dropdown | Veg<br>Non-veg |\n",
	);
	assert.equal(table.questions[0]?.kind, "radio");
	assert.deepEqual(table.questions[1]?.options, ["Veg", "Non-veg"]);
});

test("no header: one short-text question per line, numbering removed", () => {
	const list = read(
		"1. Where are you from, city?\n2) Company\n- Role\n\nQ4: Years of experience\n",
	);
	assert.equal(list.header, false);
	assert.deepEqual(
		list.questions.map((q) => [q.label, q.kind]),
		[
			["Where are you from, city?", "short_text"],
			["Company", "short_text"],
			["Role", "short_text"],
			["Years of experience", "short_text"],
		],
	);
});

test("name, email, the form's own and repeated wordings start unticked", () => {
	const college = { ...newField("short_text"), label: "College" };
	const list = read(
		"Question,Type\nFull name,Short text\nEmail address,Email\nParent's email,Email\ncollege,Short text\nCity,Short text\ncity,Short text\n",
		[...form, college],
	);
	assert.deepEqual(
		list.questions.map((q) => [q.label, q.skip]),
		[
			["Full name", "core"],
			["Email address", "core"],
			["Parent's email", null],
			["college", "existing"],
			["City", null],
			["city", "repeat"],
		],
	);
});

test("limits and empty input are refused with a reason", () => {
	assert.equal(readQuestionList("", form).ok, false);
	assert.equal(readQuestionList("Question\n\n", form).ok, false);
	assert.equal(readQuestionList("x".repeat(100_001), form).ok, false);
	const many = [
		"Question",
		...Array.from({ length: 201 }, (_, i) => `Q${i} text`),
	].join("\n");
	assert.equal(readQuestionList(many, form).ok, false);
});

test("imported fields pass the form's own rules, and break them where they should", () => {
	const q = (
		over: Partial<ImportedQuestion> & { kind: ImportedQuestion["kind"] & {} },
	) =>
		importedField({
			line: 2,
			label: "Size",
			typeWritten: "",
			required: true,
			options: [],
			help: "",
			placeholder: "e.g.",
			skip: null,
			...over,
		});
	const good = [
		q({ kind: "select", options: ["S", "M"] }),
		q({ kind: "radio", label: "Pick" }),
		q({ kind: "heading", label: "About you" }),
		q({ kind: "consent", label: "I agree" }),
		q({ kind: "file", label: "Resume" }),
	];
	assert.deepEqual(formProblems([...form, ...good], { tickets: [] }), []);
	const heading = good[2];
	assert.equal(heading?.required, false);
	assert.equal(good[1]?.placeholder, "", "radio shows no placeholder");
	assert.equal(good[0]?.settings.options?.length, 2);

	const twice = q({ kind: "select", options: ["S", "s"] });
	const long = q({ kind: "short_text", label: "x".repeat(201) });
	const problems = formProblems([...form, twice, long], { tickets: [] });
	assert.ok(
		problems.some((p) => p.fieldId === twice.id && p.area === "options"),
	);
	assert.ok(problems.some((p) => p.fieldId === long.id && p.area === "label"));
});

test("the template reads back as itself", () => {
	const text = questionTemplate().map(csvLine).join("");
	assert.deepEqual(parseCsv(text)[0], [...QUESTION_COLUMNS]);
	const list = read(text);
	assert.ok(
		list.questions.every(
			(question) => question.kind !== null && question.skip === null,
		),
	);
	const fields = list.questions.map((question) =>
		importedField({ ...question, kind: question.kind ?? "short_text" }),
	);
	assert.deepEqual(formProblems([...form, ...fields], { tickets: [] }), []);
});

test("the AI prompt names the header and every type", () => {
	const prompt = questionPrompt("Tech Summit");
	assert.match(prompt, /Tech Summit/);
	assert.match(prompt, new RegExp(QUESTION_COLUMNS.join(",")));
	for (const name of [
		"Short text",
		"Dropdown",
		"Checkboxes",
		"Section heading",
	])
		assert.match(prompt, new RegExp(name));
});

test("a question with a comma nobody quoted is joined back", () => {
	// As an AI tool wrote it, with trailing extra commas on some rows too.
	const list = read(
		[
			"Question,Type,Required,Options,Help text,Placeholder",
			"Do you have experience participating in markets or exhibitions?,Radio,no,Yes|No|A little,,",
			"If yes, please mention previous markets or exhibitions.,Long text,no,,,",
			"Briefly describe the products you plan to sell.,Long text,yes,,Tell us about your products,,",
			"Upload a few pictures of your products or previous stall setup.,File upload,no,,Upload product or stall photographs,,",
			"I confirm that the information provided is accurate and agree to follow the event guidelines.,Consent,yes,,Please confirm before submitting the registration.,",
			"Rate us, honestly,Rating,no,,,",
		].join("\n"),
	);
	assert.deepEqual(
		list.questions.map((q) => [q.label, q.kind, q.required]),
		[
			[
				"Do you have experience participating in markets or exhibitions?",
				"radio",
				false,
			],
			[
				"If yes, please mention previous markets or exhibitions.",
				"long_text",
				false,
			],
			["Briefly describe the products you plan to sell.", "long_text", true],
			[
				"Upload a few pictures of your products or previous stall setup.",
				"file",
				false,
			],
			[
				"I confirm that the information provided is accurate and agree to follow the event guidelines.",
				"consent",
				true,
			],
			// No type of ours anywhere after it: left as read, for the host to fix.
			["Rate us", null, false],
		],
	);
	assert.equal(list.questions[3]?.help, "Upload product or stall photographs");
});
