import assert from "node:assert/strict";
import { test } from "node:test";
import type { FormField } from "./form.ts";
import {
	checkPresentation,
	groupByCategory,
	type PresentationContext,
	type PresentationInput,
	percentOff,
	releaseLoops,
	ticketShown,
} from "./ticket-presentation.ts";

const A = "aaaaaaaa-0000-4000-8000-000000000001";
const B = "aaaaaaaa-0000-4000-8000-000000000002";
const C = "aaaaaaaa-0000-4000-8000-000000000003";
const Q = "bbbbbbbb-0000-4000-8000-000000000001";
const Q2 = "bbbbbbbb-0000-4000-8000-000000000002";

function field(over: Partial<FormField>): FormField {
	return {
		id: Q,
		kind: "radio",
		label: "Profession",
		placeholder: "",
		help: "",
		required: true,
		core: null,
		settings: {
			options: [
				{ id: "student", label: "Student" },
				{ id: "pro", label: "Professional" },
			],
		},
		showIf: null,
		...over,
	} as FormField;
}

const blank: PresentationInput = {
	label: "",
	labelTone: null,
	category: "",
	regularOn: false,
	regularPrice: "",
	showAfterTicketId: null,
	showIf: null,
};

const context: PresentationContext = {
	ticketId: A,
	priceMinor: 40_000n,
	tickets: [
		{ id: B, showAfterTicketId: null },
		{ id: C, showAfterTicketId: B },
	],
	fields: [field({}), field({ id: Q2, kind: "short_text", settings: {} })],
	questionInUse: null,
};

test("nothing set stores nothing", () => {
	const r = checkPresentation(blank, context);
	assert.ok(r.ok);
	assert.deepEqual(r.values, {
		label: null,
		labelTone: null,
		category: null,
		regularPriceMinor: null,
		showAfterTicketId: null,
		showIfFieldId: null,
		showIfOp: null,
		showIfValues: [],
	});
});

test("label and category are tidied and limited", () => {
	const r = checkPresentation(
		{
			...blank,
			label: "  Early   Bird ",
			labelTone: 2,
			category: " Day passes ",
		},
		context,
	);
	assert.ok(r.ok);
	assert.equal(r.values.label, "Early Bird");
	assert.equal(r.values.labelTone, 2);
	assert.equal(r.values.category, "Day passes");
	const long = checkPresentation({ ...blank, label: "x".repeat(25) }, context);
	assert.equal(!long.ok && long.field, "label");
});

test("a dot without a label is dropped", () => {
	const r = checkPresentation({ ...blank, labelTone: 3 }, context);
	assert.ok(r.ok);
	assert.equal(r.values.labelTone, null);
});

test("a regular price must be above a paid ticket's price", () => {
	const ok = checkPresentation(
		{ ...blank, regularOn: true, regularPrice: "500" },
		context,
	);
	assert.ok(ok.ok);
	assert.equal(ok.values.regularPriceMinor, 50_000n);
	const same = checkPresentation(
		{ ...blank, regularOn: true, regularPrice: "400" },
		context,
	);
	assert.equal(!same.ok && same.field, "regularPrice");
	const free = checkPresentation(
		{ ...blank, regularOn: true, regularPrice: "500" },
		{ ...context, priceMinor: 0n },
	);
	assert.equal(!free.ok && free.field, "regularPrice");
});

test("% off is rounded down and needs a real saving", () => {
	assert.equal(percentOff(50_000n, 40_000n), 20);
	assert.equal(percentOff(30_000n, 20_000n), 33);
	assert.equal(percentOff(null, 40_000n), null);
	assert.equal(percentOff(40_000n, 40_000n), null);
	// Less than one percent: nothing worth a tag.
	assert.equal(percentOff(100_000n, 99_900n), null);
});

test("a release waits for another ticket of the event, never in a ring", () => {
	const ok = checkPresentation({ ...blank, showAfterTicketId: B }, context);
	assert.ok(ok.ok);
	const self = checkPresentation({ ...blank, showAfterTicketId: A }, context);
	assert.equal(!self.ok && self.field, "showAfter");
	const foreign = checkPresentation(
		{ ...blank, showAfterTicketId: "cccccccc-0000-4000-8000-000000000009" },
		context,
	);
	assert.equal(!foreign.ok && foreign.field, "showAfter");
	// B waits for A: A can't wait for C, which waits for B.
	const ring = [
		{ id: B, showAfterTicketId: A },
		{ id: C, showAfterTicketId: B },
	];
	assert.equal(releaseLoops(A, C, ring), true);
	assert.equal(releaseLoops(A, C, context.tickets), false);
	assert.equal(releaseLoops(null, C, ring), false);
});

test("an answer rule takes one choice question asked of everyone", () => {
	const ok = checkPresentation(
		{
			...blank,
			showIf: { fieldId: Q, op: "any_of", values: ["student", "student"] },
		},
		context,
	);
	assert.ok(ok.ok);
	assert.deepEqual(ok.values.showIfValues, ["student"]);
	const text = checkPresentation(
		{ ...blank, showIf: { fieldId: Q2, op: "any_of", values: ["x"] } },
		context,
	);
	assert.equal(!text.ok && text.field, "showIf");
	const branched = checkPresentation(
		{ ...blank, showIf: { fieldId: Q, op: "any_of", values: ["student"] } },
		{
			...context,
			fields: [
				field({
					showIf: {
						match: "all",
						conditions: [{ source: "ticket", op: "any_of", value: [B] }],
					},
				}),
			],
		},
	);
	assert.equal(!branched.ok && branched.field, "showIf");
	const unknown = checkPresentation(
		{ ...blank, showIf: { fieldId: Q, op: "any_of", values: ["teacher"] } },
		context,
	);
	assert.equal(!unknown.ok && unknown.field, "showIf");
	const other = checkPresentation(
		{ ...blank, showIf: { fieldId: Q, op: "any_of", values: ["student"] } },
		{ ...context, questionInUse: Q2 },
	);
	assert.equal(!other.ok && other.field, "showIf");
});

test("a yes/no question's answers are yes and no", () => {
	const r = checkPresentation(
		{ ...blank, showIf: { fieldId: Q, op: "any_of", values: ["yes"] } },
		{ ...context, fields: [field({ kind: "yes_no", settings: {} })] },
	);
	assert.ok(r.ok);
});

test("who sees a ticket", () => {
	const none = { showAfterTicketId: null, showIfOp: null, showIfValues: null };
	assert.equal(
		ticketShown(none, () => false, undefined),
		true,
	);

	const release = { ...none, showAfterTicketId: B };
	assert.equal(
		ticketShown(release, (id) => id === B, undefined),
		true,
	);
	assert.equal(
		ticketShown(release, () => false, undefined),
		false,
	);

	const students = { ...none, showIfOp: "any_of", showIfValues: ["student"] };
	assert.equal(
		ticketShown(students, () => true, undefined),
		false,
	);
	assert.equal(
		ticketShown(students, () => true, ""),
		false,
	);
	assert.equal(
		ticketShown(students, () => true, "student"),
		true,
	);
	assert.equal(
		ticketShown(students, () => true, "pro"),
		false,
	);
	assert.equal(
		ticketShown(students, () => true, ["pro", "student"]),
		true,
	);

	const notStudents = {
		...none,
		showIfOp: "none_of",
		showIfValues: ["student"],
	};
	assert.equal(
		ticketShown(notStudents, () => true, null),
		false,
	);
	assert.equal(
		ticketShown(notStudents, () => true, "pro"),
		true,
	);
	assert.equal(
		ticketShown(notStudents, () => true, "student"),
		false,
	);
});

test("tickets gather under categories, uncategorised first", () => {
	const groups = groupByCategory([
		{ id: 1, category: "VIP" },
		{ id: 2, category: null },
		{ id: 3, category: "Day" },
		{ id: 4, category: "VIP" },
	]);
	assert.deepEqual(
		groups.map((g) => [g.category, g.tickets.map((t) => t.id)]),
		[
			[null, [2]],
			["VIP", [1, 4]],
			["Day", [3]],
		],
	);
	assert.deepEqual(groupByCategory([]), []);
});
