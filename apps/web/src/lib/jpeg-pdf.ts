/**
 * A one-page PDF holding one JPEG, filling the page: a guest's certificate
 * as a PDF, made in their browser from the image the page drew. PDF can
 * carry a JPEG as it is (the DCTDecode filter), so nothing is re-encoded and
 * no library is needed: a catalog, a page tree, a page, the image and a
 * line drawing it, then the table of where each starts.
 *
 * The page's longer side is A4's (842 points), the other in proportion, so
 * a landscape A4 design prints on A4 landscape exactly, and any other shape
 * prints whole. PDF 1.4 (ISO 32000-1 is a superset).
 */

const A4_LONG = 842;

export function jpegPdf(
	jpeg: Uint8Array,
	width: number,
	height: number,
	title: string,
): Uint8Array {
	if (!(width > 0 && height > 0)) throw new Error("No size");
	const scale = A4_LONG / Math.max(width, height);
	const pageW = round(width * scale);
	const pageH = round(height * scale);
	const encoder = new TextEncoder();
	const parts: Uint8Array[] = [];
	const offsets: number[] = [];
	let length = 0;
	const push = (part: Uint8Array | string) => {
		const bytes = typeof part === "string" ? encoder.encode(part) : part;
		parts.push(bytes);
		length += bytes.length;
	};
	const object = (n: number, body: string) => {
		offsets[n] = length;
		push(`${n} 0 obj\n${body}\nendobj\n`);
	};

	// The binary comment tells tools the file holds binary data.
	push("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
	object(1, "<< /Type /Catalog /Pages 2 0 R >>");
	object(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
	object(
		3,
		`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`,
	);
	offsets[4] = length;
	push(
		`4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${Math.round(width)} /Height ${Math.round(height)} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`,
	);
	push(jpeg);
	push("\nendstream\nendobj\n");
	const draw = `q ${pageW} 0 0 ${pageH} 0 0 cm /Im0 Do Q`;
	object(5, `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`);
	object(6, `<< /Title ${pdfString(title)} /Producer (MakeMyEvent) >>`);

	const xref = length;
	const rows = offsets
		.slice(1)
		.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`)
		.join("");
	push(
		`xref\n0 ${offsets.length}\n0000000000 65535 f \n${rows}trailer\n<< /Size ${offsets.length} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xref}\n%%EOF\n`,
	);

	const out = new Uint8Array(length);
	let at = 0;
	for (const part of parts) {
		out.set(part, at);
		at += part.length;
	}
	return out;
}

function round(n: number): number {
	return Math.round(n * 100) / 100;
}

/**
 * A text string: UTF-16BE with its byte-order mark, hex-written, so any
 * name reads right and nothing in it can end the string early.
 */
function pdfString(text: string): string {
	let hex = "FEFF";
	for (let i = 0; i < text.length; i++)
		hex += text.charCodeAt(i).toString(16).padStart(4, "0").toUpperCase();
	return `<${hex}>`;
}
