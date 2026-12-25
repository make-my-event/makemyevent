import assert from "node:assert/strict";
import { test } from "node:test";
import {
	docToLine,
	docToParagraphs,
	lineToDoc,
	paragraphsToDoc,
	runsToInline,
} from "./rich-text.ts";

test("fill-ins and breaks become their own nodes, keeping marks", () => {
	assert.deepEqual(
		runsToInline([{ text: "Hi {guest_name}!\nBye", bold: true }]),
		[
			{ type: "text", text: "Hi ", marks: [{ type: "bold" }] },
			{
				type: "fillIn",
				attrs: { field: "guest_name" },
				marks: [{ type: "bold" }],
			},
			{ type: "text", text: "!", marks: [{ type: "bold" }] },
			{ type: "hardBreak" },
			{ type: "text", text: "Bye", marks: [{ type: "bold" }] },
		],
	);
});

test("an unknown {word} stays text", () => {
	assert.deepEqual(runsToInline([{ text: "{nope}" }]), [
		{ type: "text", text: "{nope}" },
	]);
});

test("paragraphs go to the editor and back unchanged", () => {
	const paragraphs = [
		[
			{ text: "It was great to have you at " },
			{ text: "{event_title}", bold: true as const },
			{ text: ".\nSee you soon, {guest_name}." },
		],
		[
			{ text: "Photos", href: "https://photos.example.com" },
			{ text: " are up." },
		],
	];
	assert.deepEqual(docToParagraphs(paragraphsToDoc(paragraphs)), paragraphs);
});

test("empty paragraphs and the editor's edge breaks are dropped", () => {
	assert.deepEqual(
		docToParagraphs({
			type: "doc",
			content: [
				{ type: "paragraph" },
				{
					type: "paragraph",
					content: [
						{ type: "hardBreak" },
						{ type: "text", text: "a" },
						{ type: "hardBreak" },
					],
				},
				{ type: "paragraph", content: [{ type: "hardBreak" }] },
			],
		}),
		[[{ text: "a" }]],
	);
});

test("like runs are joined", () => {
	assert.deepEqual(
		docToParagraphs({
			type: "doc",
			content: [
				{
					type: "paragraph",
					content: [
						{ type: "text", text: "a", marks: [{ type: "bold" }] },
						{ type: "text", text: "b", marks: [{ type: "bold" }] },
						{ type: "text", text: "c" },
					],
				},
			],
		}),
		[[{ text: "ab", bold: true }, { text: "c" }]],
	);
});

test("a one-line text round-trips, marks dropped", () => {
	assert.equal(docToLine(lineToDoc("Team {hosted_by}")), "Team {hosted_by}");
	assert.equal(docToLine(lineToDoc("")), "");
});
