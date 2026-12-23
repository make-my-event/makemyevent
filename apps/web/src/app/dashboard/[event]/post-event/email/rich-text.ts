import {
	MAIL_FIELDS,
	type MailField,
	type MailRun,
} from "@makemyevent/core/post-event-email";

/**
 * Between what is stored (core PostEmailContent: runs of text, each plain,
 * bold or a link, with {fill_ins} and line breaks written in the text) and
 * what the editor holds (Tiptap's JSON: text with marks, hard breaks, and a
 * fill-in chip). Pure, so it is tested on its own.
 */

export type DocMark =
	| { type: "bold" }
	| { type: "link"; attrs: { href: string } };
export type DocInline =
	| { type: "text"; text: string; marks?: DocMark[] }
	| { type: "hardBreak" }
	| { type: "fillIn"; attrs: { field: MailField }; marks?: DocMark[] };
export type DocParagraph = { type: "paragraph"; content?: DocInline[] };
export type Doc = { type: "doc"; content?: DocParagraph[] };

const PIECES = /(\{[a-z_]+\}|\n)/;
const FIELD = /^\{([a-z_]+)\}$/;

function isField(name: string): name is MailField {
	return (MAIL_FIELDS as readonly string[]).includes(name);
}

/** One paragraph's runs, as the editor's inline nodes. */
export function runsToInline(runs: MailRun[]): DocInline[] {
	const out: DocInline[] = [];
	for (const run of runs) {
		const marks: DocMark[] = [];
		if (run.bold) marks.push({ type: "bold" });
		if (run.href) marks.push({ type: "link", attrs: { href: run.href } });
		for (const piece of run.text.split(PIECES)) {
			if (!piece) continue;
			if (piece === "\n") {
				out.push({ type: "hardBreak" });
				continue;
			}
			const field = FIELD.exec(piece)?.[1];
			if (field && isField(field)) {
				out.push(
					marks.length
						? { type: "fillIn", attrs: { field }, marks }
						: { type: "fillIn", attrs: { field } },
				);
				continue;
			}
			out.push(
				marks.length
					? { type: "text", text: piece, marks }
					: { type: "text", text: piece },
			);
		}
	}
	return out;
}

/** The editor's inline nodes, as runs: like ones joined, empty ones gone. */
export function inlineToRuns(inline: DocInline[] | undefined): MailRun[] {
	const runs: MailRun[] = [];
	for (const node of inline ?? []) {
		let text: string;
		let bold = false;
		let href: string | undefined;
		if (node.type === "hardBreak") text = "\n";
		else {
			text = node.type === "fillIn" ? `{${node.attrs.field}}` : node.text;
			for (const mark of node.marks ?? []) {
				if (mark.type === "bold") bold = true;
				if (mark.type === "link") href = mark.attrs.href;
			}
		}
		// A break carries the marks of the text before it.
		const last = runs.at(-1);
		const plain = node.type === "hardBreak";
		if (
			last &&
			(plain || (Boolean(last.bold) === bold && last.href === href))
		) {
			last.text += text;
			continue;
		}
		const run: MailRun = { text };
		if (bold) run.bold = true;
		if (href) run.href = href;
		runs.push(run);
	}
	// Breaks at either end of a paragraph are the editor's, not the writer's.
	const first = runs[0];
	if (first) first.text = first.text.replace(/^\n+/, "");
	const last = runs.at(-1);
	if (last) last.text = last.text.replace(/\n+$/, "");
	return runs.filter((r) => r.text.length > 0);
}

/** The stored paragraphs as an editor document. */
export function paragraphsToDoc(paragraphs: MailRun[][]): Doc {
	return {
		type: "doc",
		content: paragraphs.map((runs) => {
			const content = runsToInline(runs);
			return content.length
				? { type: "paragraph", content }
				: { type: "paragraph" };
		}),
	};
}

/** The editor document as stored paragraphs; empty ones left out. */
export function docToParagraphs(doc: Doc): MailRun[][] {
	return (doc.content ?? [])
		.map((p) => inlineToRuns(p.content))
		.filter((runs) => runs.length > 0);
}

/** A one-line text (heading, sign-off) as an editor document. */
export function lineToDoc(text: string): Doc {
	return paragraphsToDoc([[{ text }]]);
}

/** A one-line editor document as text: marks dropped, breaks as spaces. */
export function docToLine(doc: Doc): string {
	return (doc.content ?? [])
		.flatMap((p) => inlineToRuns(p.content))
		.map((r) => r.text)
		.join(" ")
		.replace(/\n/g, " ");
}
