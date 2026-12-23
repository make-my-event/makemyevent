import assert from "node:assert/strict";
import { test } from "node:test";
import { jpegPdf } from "./jpeg-pdf.ts";

// Not a real JPEG: the writer carries the bytes as they are.
const fake = new Uint8Array([0xff, 0xd8, 0x00, 0x01, 0x02, 0xff, 0xd9]);

function text(bytes: Uint8Array): string {
	return Buffer.from(bytes).toString("latin1");
}

test("a landscape image fills a landscape A4 page", () => {
	const pdf = text(jpegPdf(fake, 3508, 2480, "Asha's certificate"));
	assert.ok(pdf.startsWith("%PDF-1.4\n"));
	assert.ok(pdf.trimEnd().endsWith("%%EOF"));
	assert.match(pdf, /\/MediaBox \[0 0 842 595\.26\]/);
	assert.match(pdf, /\/Width 3508 \/Height 2480/);
	assert.match(pdf, /\/Length 7 >>\nstream\n\xff\xd8/);
});

test("every object starts where the table says", () => {
	const bytes = jpegPdf(fake, 1000, 1400, "Test");
	const pdf = text(bytes);
	const start = Number(/startxref\n(\d+)/.exec(pdf)?.[1]);
	assert.ok(pdf.slice(start).startsWith("xref\n0 7\n"));
	const rows = pdf
		.slice(start)
		.split("\n")
		.slice(3, 9)
		.map((row) => Number(row.slice(0, 10)));
	rows.forEach((at, i) => {
		assert.ok(pdf.slice(at).startsWith(`${i + 1} 0 obj`), `object ${i + 1}`);
	});
	assert.match(pdf, /\/MediaBox \[0 0 601\.43 842\]/);
});

test("the title is written so no name can break out of it", () => {
	const pdf = text(jpegPdf(fake, 10, 10, "A) /Evil"));
	assert.match(pdf, /\/Title <FEFF0041002900200[0-9A-F]+>/);
	assert.doesNotMatch(pdf, /\/Evil/);
});
