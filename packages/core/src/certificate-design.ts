import { z } from "zod";

/**
 * A certificate: the organizer's own design (a picture), what is printed on
 * it for each guest, and which guests get it. Checked the same way in the
 * editor and on the server; the database holds the outline again
 * (certificates migration).
 *
 * Positions are in the sheet's own units: 1600 wide, and as tall as the
 * picture's shape makes it, from the top left. So a layer stays put whatever
 * size the picture was uploaded at. Everything stays inside the safe area,
 * CERT_SAFE from each edge, so nothing is cut when it is printed.
 */

export const CERT_WIDTH = 1600;
export const CERT_SAFE = 24;
export const CERT_NAME_MAX = 60;
export const CERT_LAYERS_MAX = 20;
export const CERT_PICTURES_MAX = 4;
export const CERT_OWN_TEXT_MAX = 120;
export const CERT_QR_MIN = 88;
export const CERT_QR_MAX = 400;
export const CERT_TEXT_MIN = 10;
export const CERT_TEXT_MAX = 200;
export const CERT_LINES_MAX = 3;
/** The uploaded design's longest side below this prints blurry (A4 at 300 dpi). */
export const CERT_SHARP_PX = 2480;
export const CERT_RULES_MAX = 10;
export const CERT_PICKED_MAX = 500;

/** What a text layer can show, besides an answer or the organizer's words. */
export const CERT_FIELDS = [
	"guest_name",
	"team_name",
	"ticket_name",
	"event_title",
	"event_dates",
	"venue",
	"hosted_by",
	"certificate_id",
	"issued_on",
] as const;
export type CertField = (typeof CERT_FIELDS)[number];

export const CERT_FIELD_LABELS: Record<CertField, string> = {
	guest_name: "Guest name",
	team_name: "Team name",
	ticket_name: "Ticket name",
	event_title: "Event title",
	event_dates: "Event dates",
	venue: "Venue",
	hosted_by: "Hosted by",
	certificate_id: "Certificate ID",
	issued_on: "Issue date",
};

/** How the Add text menu groups them. */
export const CERT_FIELD_GROUPS: { label: string; fields: CertField[] }[] = [
	{ label: "Guest", fields: ["guest_name", "team_name", "ticket_name"] },
	{
		label: "Event",
		fields: ["event_title", "event_dates", "venue", "hosted_by"],
	},
	{ label: "Certificate", fields: ["certificate_id", "issued_on"] },
];

/** Faces a certificate may use, all under the SIL Open Font License. */
export const CERT_FONTS = [
	"playfair-display",
	"great-vibes",
	"ibm-plex-serif",
	"ibm-plex-sans",
	"bricolage-grotesque",
] as const;
export type CertFont = (typeof CERT_FONTS)[number];

export const CERT_FONT_NAMES: Record<CertFont, string> = {
	"playfair-display": "Playfair Display",
	"great-vibes": "Great Vibes (script)",
	"ibm-plex-serif": "IBM Plex Serif",
	"ibm-plex-sans": "IBM Plex Sans",
	"bricolage-grotesque": "Bricolage Grotesque",
};

/** The guest's name starts in a formal serif; small print in a plain sans. */
export const CERT_NAME_FONT: CertFont = "playfair-display";
export const CERT_SMALL_FONT: CertFont = "ibm-plex-sans";

/**
 * A text colour: any, to match the organizer's own artwork. These are
 * certificate artwork, printed on the organizer's picture, never interface
 * colours (design-spec.md, Certificate colours).
 */
export const CERT_COLOUR = /^#[0-9a-f]{6}$/;

/**
 * Where an uploaded picture is stored: the event's own folder, under the name
 * the server gave it (apps/web, api/events/[id]/media). The database also
 * checks the folder is the certificate's own event.
 */
export const CERT_IMAGE_PATH =
	/^events\/[0-9a-f-]{36}\/cert-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.webp$/;

const id = z.string().regex(/^[a-z0-9]{1,12}$/);
const at = z.number().int().min(0).max(20000);

const textSource = z.discriminatedUnion("type", [
	z.object({ type: z.literal("field"), field: z.enum(CERT_FIELDS) }),
	z.object({ type: z.literal("question"), fieldId: z.uuid() }),
	z.object({
		type: z.literal("own"),
		text: z.string().trim().min(1).max(CERT_OWN_TEXT_MAX),
	}),
]);
export type CertTextSource = z.infer<typeof textSource>;

const textLayer = z.object({
	id,
	kind: z.literal("text"),
	source: textSource,
	x: at,
	y: at,
	width: z
		.number()
		.int()
		.min(60)
		.max(CERT_WIDTH - 2 * CERT_SAFE),
	size: z.number().int().min(CERT_TEXT_MIN).max(CERT_TEXT_MAX),
	font: z.enum(CERT_FONTS),
	bold: z.boolean(),
	align: z.enum(["left", "center", "right"]),
	lines: z.number().int().min(1).max(CERT_LINES_MAX),
	colour: z.string().regex(CERT_COLOUR),
});
export type CertTextLayer = z.infer<typeof textLayer>;

const pictureLayer = z.object({
	id,
	kind: z.literal("picture"),
	path: z.string().regex(CERT_IMAGE_PATH),
	x: at,
	y: at,
	width: z
		.number()
		.int()
		.min(40)
		.max(CERT_WIDTH - 2 * CERT_SAFE),
	/** Follows the picture's own shape; set when it is placed or resized. */
	height: z.number().int().min(8).max(20000),
});
export type CertPictureLayer = z.infer<typeof pictureLayer>;

const qrLayer = z.object({
	id: z.literal("qr"),
	kind: z.literal("qr"),
	x: at,
	y: at,
	size: z.number().int().min(CERT_QR_MIN).max(CERT_QR_MAX),
});
export type CertQrLayer = z.infer<typeof qrLayer>;

export type CertLayer = CertTextLayer | CertPictureLayer | CertQrLayer;

/** The sheet's height, in sheet units, for a picture of this shape. */
export function sheetHeight(image: { width: number; height: number }): number {
	return Math.round((CERT_WIDTH * image.height) / image.width);
}

/** A text layer's line height, as a share of its size. */
export const CERT_LINE_HEIGHT = 1.2;

/** A layer's box, in sheet units. Text: as tall as all its lines. */
export function certLayerBox(layer: CertLayer): {
	x: number;
	y: number;
	width: number;
	height: number;
} {
	if (layer.kind === "qr")
		return { x: layer.x, y: layer.y, width: layer.size, height: layer.size };
	if (layer.kind === "picture")
		return {
			x: layer.x,
			y: layer.y,
			width: layer.width,
			height: layer.height,
		};
	return {
		x: layer.x,
		y: layer.y,
		width: layer.width,
		height: Math.ceil(layer.size * CERT_LINE_HEIGHT * layer.lines),
	};
}

/** Moved back inside the safe area, keeping its size. */
export function clampCertLayer<L extends CertLayer>(
	layer: L,
	height: number,
): L {
	const box = certLayerBox(layer);
	const max = (span: number, room: number) => room - CERT_SAFE - span;
	return {
		...layer,
		x: Math.round(
			Math.min(Math.max(layer.x, CERT_SAFE), max(box.width, CERT_WIDTH)),
		),
		y: Math.round(
			Math.min(Math.max(layer.y, CERT_SAFE), max(box.height, height)),
		),
	};
}

function inside(layer: CertLayer, height: number): boolean {
	const b = certLayerBox(layer);
	return (
		b.x >= CERT_SAFE &&
		b.y >= CERT_SAFE &&
		b.x + b.width <= CERT_WIDTH - CERT_SAFE &&
		b.y + b.height <= height - CERT_SAFE
	);
}

const image = z.object({
	path: z.string().regex(CERT_IMAGE_PATH),
	/** The stored picture's pixels, which set the sheet's shape. */
	width: z.number().int().min(300).max(12000),
	height: z.number().int().min(300).max(12000),
});

export const certificateDesign = z
	.object({
		/** Null until the organizer uploads their design. */
		image: image.nullable(),
		layers: z
			.array(z.discriminatedUnion("kind", [textLayer, pictureLayer, qrLayer]))
			.max(CERT_LAYERS_MAX),
	})
	.superRefine((design, ctx) => {
		if (!design.image) {
			if (design.layers.length > 0)
				ctx.addIssue({
					code: "custom",
					message: "Upload your design before placing anything on it.",
				});
			return;
		}
		const ratio = design.image.height / design.image.width;
		if (ratio < 0.25 || ratio > 4)
			ctx.addIssue({
				code: "custom",
				message: "Use a design no more than 4 times as long as it is wide.",
			});
		const height = sheetHeight(design.image);
		if (design.layers.filter((l) => l.kind === "qr").length > 1)
			ctx.addIssue({
				code: "custom",
				message: "A certificate has one verify code at most.",
			});
		if (
			design.layers.filter((l) => l.kind === "picture").length >
			CERT_PICTURES_MAX
		)
			ctx.addIssue({
				code: "custom",
				message: `A certificate has ${CERT_PICTURES_MAX} pictures at most.`,
			});
		const ids = new Set(design.layers.map((l) => l.id));
		if (ids.size !== design.layers.length)
			ctx.addIssue({ code: "custom", message: "Layer ids repeat." });
		if (!design.layers.every((l) => inside(l, height)))
			ctx.addIssue({
				code: "custom",
				message: "Keep everything inside the dashed line.",
			});
	});
export type CertificateDesign = z.infer<typeof certificateDesign>;

/** Every picture the design names, its own design first. */
export function certImagePaths(design: CertificateDesign): string[] {
	return [
		...(design.image ? [design.image.path] : []),
		...design.layers.flatMap((l) => (l.kind === "picture" ? [l.path] : [])),
	];
}

/**
 * The guest's name, placed where a fresh upload most often has room for it:
 * centred, a little above the middle, on up to two lines.
 */
export function firstNameLayer(height: number): CertTextLayer {
	const size = 84;
	const lines = 2;
	return {
		id: "name",
		kind: "text",
		source: { type: "field", field: "guest_name" },
		x: 380,
		y: Math.max(
			CERT_SAFE,
			Math.round(height / 2 - size * CERT_LINE_HEIGHT * lines * 0.75),
		),
		width: 840,
		size,
		font: CERT_NAME_FONT,
		bold: false,
		align: "center",
		lines,
		colour: "#1b1a18",
	};
}

// ---- Fitting long text ------------------------------------------------------

/** The width of `text` set at `size`; the caller measures with the real face. */
export type MeasureText = (text: string, size: number) => number;

export type FittedText = {
	size: number;
	lines: string[];
	/** It doesn't fit even at the smallest size on every line allowed. */
	over: boolean;
};

/** One line down to this share of the set size before wrapping. */
export const CERT_SHRINK_ONE_LINE = 0.7;
/** The last line allowed goes down to this share. */
export const CERT_SHRINK_LAST = 0.6;

function wrap(text: string, size: number, width: number, measure: MeasureText) {
	const lines: string[] = [];
	let line = "";
	for (const word of text.split(" ")) {
		const next = line ? `${line} ${word}` : word;
		if (!line || measure(next, size) <= width) line = next;
		else {
			lines.push(line);
			line = word;
		}
	}
	if (line) lines.push(line);
	return lines;
}

/**
 * How a value is set in a text layer, the same in the editor and the
 * renderer. As Accredible, Certifier and Sertifier do: shrink to fit on one
 * line first (down to 70%), then wrap onto the next line at the largest size
 * that fits; the last line allowed goes down to 60%. Only the values that
 * need it get smaller.
 */
export function fitText(
	value: string,
	layer: Pick<CertTextLayer, "size" | "width" | "lines">,
	measure: MeasureText,
): FittedText {
	const text = value.replace(/\s+/g, " ").trim();
	if (!text) return { size: layer.size, lines: [], over: false };
	const fits = (size: number, most: number) => {
		const lines = wrap(text, size, layer.width, measure);
		return lines.length <= most &&
			lines.every((l) => measure(l, size) <= layer.width)
			? lines
			: null;
	};
	for (let most = 1; most <= layer.lines; most++) {
		const share =
			most === layer.lines ? CERT_SHRINK_LAST : CERT_SHRINK_ONE_LINE;
		const floor = Math.max(CERT_TEXT_MIN, Math.round(layer.size * share));
		for (let size = layer.size; size >= floor; size--) {
			const lines = fits(size, most);
			if (lines) return { size, lines, over: false };
		}
	}
	const size = Math.max(
		CERT_TEXT_MIN,
		Math.round(layer.size * CERT_SHRINK_LAST),
	);
	return {
		size,
		lines: wrap(text, size, layer.width, measure).slice(0, layer.lines),
		over: true,
	};
}

// ---- Who gets it ------------------------------------------------------------

const rule = z.discriminatedUnion("type", [
	z.object({
		type: z.literal("check_in"),
		/** Checked in on any day, on every day, or never. */
		mode: z.enum(["any_day", "every_day", "never"]),
	}),
	z.object({
		type: z.literal("ticket"),
		ticketIds: z.array(z.uuid()).min(1).max(50),
	}),
	z.object({
		type: z.literal("answer"),
		fieldId: z.uuid(),
		/** The answer is one of `values`, or none of them. */
		op: z.enum(["any_of", "none_of"]),
		values: z.array(z.string().trim().min(1).max(300)).min(1).max(50),
	}),
	z.object({
		type: z.literal("team"),
		mode: z.enum(["on_team", "no_team"]),
	}),
	z.object({
		type: z.literal("picked"),
		registrationIds: z.array(z.uuid()).min(1).max(CERT_PICKED_MAX),
	}),
]);
export type CertRule = z.infer<typeof rule>;
export type CertRuleType = CertRule["type"];

export const CERT_RULE_NAMES: Record<CertRuleType, string> = {
	check_in: "Check-in",
	ticket: "Ticket",
	answer: "Form answer",
	team: "Team",
	picked: "Picked by hand",
};

/**
 * Confirmed guests who match all (or any) of the rules. No rules: every
 * confirmed guest. Cancelled and waitlisted guests never match.
 */
export const certificateRules = z.object({
	match: z.enum(["all", "any"]),
	rules: z.array(rule).max(CERT_RULES_MAX),
});
export type CertificateRules = z.infer<typeof certificateRules>;

/** A new certificate's rules: everyone who checked in. */
export function defaultCertificateRules(): CertificateRules {
	return { match: "all", rules: [{ type: "check_in", mode: "any_day" }] };
}

export const certificateName = z
	.string()
	.transform((s) => s.replace(/\s+/g, " ").trim())
	.pipe(
		z
			.string()
			.min(1, "Name the certificate.")
			.max(
				CERT_NAME_MAX,
				`Keep the name to ${CERT_NAME_MAX} characters or fewer.`,
			),
	);

// ---- What is printed --------------------------------------------------------

/** One guest's values for every field, and their answers by question id. */
export type CertValues = Record<CertField, string> & {
	answers: Record<string, string>;
};

/** The words a text layer prints for one guest, spaces tidied. */
export function certLayerText(
	layer: CertTextLayer,
	values: CertValues,
): string {
	const s = layer.source;
	const raw =
		s.type === "own"
			? s.text
			: s.type === "field"
				? values[s.field]
				: (values.answers[s.fieldId] ?? "");
	return raw.replace(/\s+/g, " ").trim();
}

/** A certificate ID's shape, shown before one is issued. */
export const SAMPLE_CERT_ID = "MME-C-7K2Q-9F4B";
