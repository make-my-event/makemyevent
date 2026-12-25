import assert from "node:assert/strict";
import { test } from "node:test";
import {
	CERT_LAYERS_MAX,
	CERT_SAFE,
	type CertificateDesign,
	type CertTextLayer,
	certificateDesign,
	certificateName,
	certificateRules,
	certImagePaths,
	certLayerBox,
	certLayerText,
	clampCertLayer,
	defaultCertificateRules,
	firstNameLayer,
	fitText,
	type MeasureText,
	sheetHeight,
} from "./certificate-design.ts";

const EVENT = "0b9a4b6e-2f4c-4d3a-9a51-7d1f0c2b3e4a";
const path = (n: string) =>
	`events/${EVENT}/cert-${n.padStart(8, "0")}-1111-4111-8111-111111111111.webp`;
const A4 = { path: path("a"), width: 3508, height: 2480 };
const height = sheetHeight(A4);

function design(layers: CertificateDesign["layers"]): unknown {
	return { image: A4, layers };
}

const name = firstNameLayer(height);

test("an A4 landscape sheet is 1600 by 1131", () => {
	assert.equal(height, 1131);
});

test("a fresh upload with the guest's name passes", () => {
	assert.equal(certificateDesign.safeParse(design([name])).success, true);
	assert.equal(name.font, "playfair-display");
	assert.equal(name.lines, 2);
});

test("nothing uploaded yet: an empty design, and no layers", () => {
	assert.equal(
		certificateDesign.safeParse({ image: null, layers: [] }).success,
		true,
	);
	assert.equal(
		certificateDesign.safeParse({ image: null, layers: [name] }).success,
		false,
	);
});

test("text, pictures and a verify code", () => {
	const ok = design([
		name,
		{
			id: "sig1",
			kind: "picture",
			path: path("b"),
			x: 280,
			y: 790,
			width: 260,
			height: 87,
		},
		{ id: "qr", kind: "qr", x: 84, y: 880, size: 120 },
		{
			id: "id",
			kind: "text",
			source: { type: "field", field: "certificate_id" },
			x: 1180,
			y: 975,
			width: 340,
			size: 18,
			font: "ibm-plex-sans",
			bold: false,
			align: "right",
			lines: 1,
			colour: "#5b6478",
		},
		{
			id: "q",
			kind: "text",
			source: { type: "question", fieldId: EVENT },
			x: 500,
			y: 752,
			width: 600,
			size: 26,
			font: "ibm-plex-serif",
			bold: true,
			align: "center",
			lines: 1,
			colour: "#ffffff",
		},
	]);
	assert.equal(certificateDesign.safeParse(ok).success, true);
});

test("refuses what would break a certificate", () => {
	const bad = (layers: CertificateDesign["layers"]) =>
		certificateDesign.safeParse(design(layers)).success;
	assert.equal(bad([{ ...name, colour: "red" }]), false, "named colour");
	assert.equal(bad([{ ...name, colour: "#FFF" }]), false, "short colour");
	assert.equal(bad([{ ...name, lines: 4 }]), false, "four lines");
	assert.equal(bad([{ ...name, size: 9 }]), false, "too small");
	assert.equal(bad([{ ...name, x: 2 }]), false, "outside the safe area");
	assert.equal(bad([{ ...name, y: 1100 }]), false, "off the bottom");
	assert.equal(bad([name, { ...name }]), false, "repeated id");
	assert.equal(
		bad([
			{ id: "qr", kind: "qr", x: 84, y: 400, size: 120 },
			{ id: "qr", kind: "qr", x: 400, y: 400, size: 120 },
		]),
		false,
		"two codes",
	);
	const pic = (i: number) => ({
		id: `p${i}`,
		kind: "picture" as const,
		path: path(String(i)),
		x: 40 + i * 200,
		y: 100,
		width: 150,
		height: 50,
	});
	assert.equal(bad([0, 1, 2, 3].map(pic)), true, "four pictures");
	assert.equal(bad([0, 1, 2, 3, 4].map(pic)), false, "five pictures");
	assert.equal(
		bad([{ ...pic(0), path: "https://example.com/x.png" }]),
		false,
		"a picture from elsewhere",
	);
	assert.equal(
		bad(
			Array.from({ length: CERT_LAYERS_MAX + 1 }, (_, i) => ({
				...name,
				id: `t${i}`,
				lines: 1,
			})),
		),
		false,
		"too many layers",
	);
});

test("a design far longer than wide is refused", () => {
	assert.equal(
		certificateDesign.safeParse({
			image: { path: path("c"), width: 400, height: 2000 },
			layers: [],
		}).success,
		false,
	);
});

test("clamping brings a layer back inside, keeping its size", () => {
	const moved = clampCertLayer({ ...name, x: -50, y: 5000 }, height);
	const box = certLayerBox(moved);
	assert.equal(moved.x, CERT_SAFE);
	assert.equal(box.y + box.height, height - CERT_SAFE);
	assert.equal(moved.width, name.width);
});

test("every picture the design names", () => {
	const d = certificateDesign.parse(
		design([
			name,
			{
				id: "s",
				kind: "picture",
				path: path("d"),
				x: 100,
				y: 100,
				width: 100,
				height: 40,
			},
		]),
	);
	assert.deepEqual(certImagePaths(d), [A4.path, path("d")]);
});

// A face where every character is half the size wide.
const measure: MeasureText = (text, size) => text.length * size * 0.5;
const layer: Pick<CertTextLayer, "size" | "width" | "lines"> = {
	size: 80,
	width: 800,
	lines: 2,
};

test("a short name keeps its size on one line", () => {
	assert.deepEqual(fitText("Asha Rao", layer, measure), {
		size: 80,
		lines: ["Asha Rao"],
		over: false,
	});
});

test("a longer name shrinks on one line before wrapping", () => {
	// 24 characters: 960 wide at 80, fits at 66 (70% floor is 56).
	const got = fitText("Subrahmanya Lakshminaray", layer, measure);
	assert.equal(got.lines.length, 1);
	assert.equal(got.size, 66);
	assert.equal(got.over, false);
});

test("past 70% on one line, it wraps at the largest size that fits", () => {
	// 47 characters: would need 34 on one line, below the floor.
	const got = fitText(
		"Venkata Satya Sai Subrahmanya Lakshminarayana M",
		layer,
		measure,
	);
	assert.equal(got.lines.length, 2);
	assert.equal(got.over, false);
	assert.ok(got.size <= 80 && got.size >= 48);
	for (const l of got.lines) assert.ok(measure(l, got.size) <= layer.width);
});

test("one line allowed: shrinks to 60%, then says it doesn't fit", () => {
	const one = { ...layer, lines: 1 };
	assert.equal(fitText("Abcdefghijklmnopqrstuvwxyz", one, measure).size, 61);
	const over = fitText(
		"Venkata Satya Sai Subrahmanya Lakshmi Rao",
		one,
		measure,
	);
	assert.equal(over.over, true);
	assert.equal(over.size, 48);
	assert.equal(over.lines.length, 1);
});

test("spaces are tidied and empty text sets nothing", () => {
	assert.deepEqual(fitText("  Asha   Rao ", layer, measure).lines, [
		"Asha Rao",
	]);
	assert.deepEqual(fitText("   ", layer, measure).lines, []);
});

test("rules: the default is everyone who checked in", () => {
	assert.deepEqual(certificateRules.parse(defaultCertificateRules()), {
		match: "all",
		rules: [{ type: "check_in", mode: "any_day" }],
	});
});

test("rules: each kind, and what is refused", () => {
	const ok = (r: unknown) =>
		certificateRules.safeParse({ match: "any", rules: [r] }).success;
	assert.equal(ok({ type: "ticket", ticketIds: [EVENT] }), true);
	assert.equal(ok({ type: "ticket", ticketIds: [] }), false);
	assert.equal(
		ok({ type: "answer", fieldId: EVENT, op: "none_of", values: ["1st"] }),
		true,
	);
	assert.equal(
		ok({ type: "answer", fieldId: EVENT, op: "is", values: ["1st"] }),
		false,
	);
	assert.equal(ok({ type: "team", mode: "on_team" }), true);
	assert.equal(ok({ type: "picked", registrationIds: [EVENT] }), true);
	assert.equal(ok({ type: "check_in", mode: "sometimes" }), false);
	assert.equal(
		certificateRules.safeParse({ match: "most", rules: [] }).success,
		false,
	);
});

test("a certificate's name is tidied and kept short", () => {
	assert.equal(certificateName.parse("  Podium   winners "), "Podium winners");
	assert.equal(certificateName.safeParse("   ").success, false);
	assert.equal(certificateName.safeParse("x".repeat(61)).success, false);
});

test("a layer prints its field, answer or own words", () => {
	const values = {
		guest_name: "  Asha   Rao ",
		team_name: "",
		ticket_name: "General",
		event_title: "Summit",
		event_dates: "Dec 20, 2026",
		venue: "Hall A",
		hosted_by: "Club",
		certificate_id: "MME-C-1",
		issued_on: "Dec 22, 2026",
		answers: { [EVENT]: "RV College" },
	};
	assert.equal(certLayerText(name, values), "Asha Rao");
	assert.equal(
		certLayerText(
			{ ...name, source: { type: "question", fieldId: EVENT } },
			values,
		),
		"RV College",
	);
	assert.equal(
		certLayerText(
			{ ...name, source: { type: "question", fieldId: "x" } },
			values,
		),
		"",
	);
	assert.equal(
		certLayerText(
			{ ...name, source: { type: "own", text: "For grit" } },
			values,
		),
		"For grit",
	);
});
