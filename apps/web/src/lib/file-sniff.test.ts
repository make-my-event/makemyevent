import assert from "node:assert/strict";
import { test } from "node:test";
import { claimedType, sniffFile } from "./file-sniff.ts";

const bytes = (...parts: (number[] | string)[]) =>
	new Uint8Array(
		parts.flatMap((p) => (typeof p === "string" ? [...Buffer.from(p)] : p)),
	);

test("PDF, JPEG, PNG and WebP are known by their bytes", () => {
	assert.equal(sniffFile(bytes("%PDF-1.7\n"))?.type, "pdf");
	assert.equal(sniffFile(bytes([0xff, 0xd8, 0xff, 0xe0]))?.mime, "image/jpeg");
	assert.equal(
		sniffFile(bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))?.mime,
		"image/png",
	);
	assert.equal(
		sniffFile(bytes("RIFF", [0, 0, 0, 0], "WEBPVP8 "))?.mime,
		"image/webp",
	);
});

test("anything else is refused, whatever it is called", () => {
	assert.equal(sniffFile(bytes("MZ\x90\x00")), null); // a program
	assert.equal(sniffFile(bytes("<svg xmlns=")), null);
	assert.equal(sniffFile(bytes("PK\x03\x04")), null); // zip, docx
	assert.equal(sniffFile(bytes(" %PDF-1.7")), null); // junk before the header
	assert.equal(sniffFile(bytes("RIFF", [0, 0, 0, 0], "WAVE")), null);
	assert.equal(sniffFile(new Uint8Array()), null);
});

test("a browser's stated type only picks the kind", () => {
	assert.equal(claimedType("application/pdf"), "pdf");
	assert.equal(claimedType("image/png"), "image");
	assert.equal(claimedType("image/heic"), null);
	assert.equal(claimedType("image/svg+xml"), null);
	assert.equal(claimedType(""), null);
});
