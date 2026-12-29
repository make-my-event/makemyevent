import assert from "node:assert/strict";
import { test } from "node:test";
import {
	contrast,
	eventTheme,
	eventThemeCss,
	eventThemeInput,
	fromOklch,
	posterColour,
	THEME_CONTRAST,
	themeFromColumns,
	toOklch,
} from "./event-theme.ts";

const PAPER = { light: "#f7f6f2", dark: "#131211" } as const;

test("the editor's choice becomes the four columns, each null when unused", () => {
	assert.equal(
		eventThemeInput.parse({ fill: "default", color: "#123456" }),
		null,
	);
	assert.deepEqual(
		eventThemeInput.parse({ fill: "solid", color: " 7048E8 " }),
		{
			fill: "solid",
			color: "#7048e8",
			color2: null,
			angle: null,
		},
	);
	assert.deepEqual(
		eventThemeInput.parse({
			fill: "linear",
			color: "#F76707",
			color2: "#c2255c",
			angle: -45,
		}),
		{ fill: "linear", color: "#f76707", color2: "#c2255c", angle: 315 },
	);
	assert.deepEqual(
		eventThemeInput.parse({
			fill: "radial",
			color: "#1098ad",
			color2: "#4c6ef5",
			angle: 90,
		}),
		{ fill: "radial", color: "#1098ad", color2: "#4c6ef5", angle: null },
	);
});

test("anything that isn't a colour code is refused", () => {
	for (const color of [
		"red",
		"#fff",
		"#12345g",
		"#000;}body{x:y",
		"",
		"rgb(0,0,0)",
	])
		assert.equal(
			eventThemeInput.safeParse({ fill: "solid", color }).success,
			false,
			color,
		);
	assert.equal(
		eventThemeInput.safeParse({ fill: "linear", color: "#f76707" }).success,
		false,
		"a gradient needs its second colour",
	);
	assert.equal(
		eventThemeInput.safeParse({ fill: "conic", color: "#f76707" }).success,
		false,
	);
});

test("stored columns read back, and anything off is the default page", () => {
	assert.deepEqual(
		themeFromColumns({
			themeFill: "solid",
			themeColor: "#7048e8",
			themeColor2: null,
			themeAngle: null,
		}),
		{ fill: "solid", color: "#7048e8", color2: null, angle: null },
	);
	assert.equal(
		themeFromColumns({
			themeFill: null,
			themeColor: null,
			themeColor2: null,
			themeAngle: null,
		}),
		null,
	);
	assert.equal(
		themeFromColumns({
			themeFill: "solid",
			themeColor: "nope",
			themeColor2: null,
			themeAngle: null,
		}),
		null,
	);
	assert.equal(eventTheme(null), null);
	assert.equal(eventThemeCss(null, "[data-event-theme]"), "");
});

test("OKLCH goes there and back", () => {
	for (const hex of [
		"#1f7a4d",
		"#7048e8",
		"#f76707",
		"#000000",
		"#ffffff",
		"#808080",
	]) {
		const [L, C, H] = toOklch(hex);
		assert.equal(fromOklch(L, C, H), hex, hex);
	}
});

test("every colour reads at 4.5:1 on its cards and under button text, in both modes", () => {
	let checked = 0;
	for (let h = 0; h < 360; h += 15)
		for (const L of [0.15, 0.35, 0.55, 0.75, 0.95])
			for (const C of [0, 0.08, 0.2]) {
				const color = fromOklch(L, C, h);
				for (const fill of ["solid", "linear", "radial"] as const) {
					const theme =
						fill === "solid"
							? { fill, color, color2: null, angle: null }
							: {
									fill,
									color,
									color2: fromOklch(1 - L, C, (h + 90) % 360),
									angle: fill === "linear" ? 135 : null,
								};
					const result = eventTheme(theme);
					assert.ok(result);
					for (const mode of ["light", "dark"] as const) {
						const surface = result[mode]["--surface"] as string;
						for (const c of result.colours[mode]) {
							assert.ok(
								contrast(c.shown, surface) >= THEME_CONTRAST,
								`${mode} ${c.picked} on card`,
							);
							assert.ok(
								contrast(c.shown, PAPER[mode]) >= THEME_CONTRAST,
								`${mode} ${c.picked} button`,
							);
							checked++;
						}
						// Body and grey text on the tinted card.
						const { ink, paper } =
							mode === "light"
								? { ink: "#1b1a18", paper: PAPER.light }
								: { ink: "#e6e4de", paper: PAPER.dark };
						assert.ok(contrast(ink, surface) >= 7, `${mode} ink on ${surface}`);
						const mix = (a: string, b: string, t: number) =>
							`#${[1, 3, 5]
								.map((i) =>
									Math.round(
										Number.parseInt(a.slice(i, i + 2), 16) * t +
											Number.parseInt(b.slice(i, i + 2), 16) * (1 - t),
									)
										.toString(16)
										.padStart(2, "0"),
								)
								.join("")}`;
						assert.ok(
							contrast(mix(ink, paper, 0.65), surface) >= THEME_CONTRAST,
							`${mode} muted on ${surface}`,
						);
					}
				}
			}
	assert.ok(checked > 1000);
});

test("a colour that already reads well is shown as picked", () => {
	const result = eventTheme({
		fill: "solid",
		color: "#1f7a4d",
		color2: null,
		angle: null,
	});
	assert.equal(result?.colours.light[0]?.adjusted, false);
	assert.equal(result?.light["--stamp"], "#1f7a4d");
	// Too pale to read in light mode: darkened, same hue.
	const pale = eventTheme({
		fill: "solid",
		color: "#ffd43b",
		color2: null,
		angle: null,
	});
	const shown = pale?.colours.light[0];
	assert.equal(shown?.adjusted, true);
	assert.ok(
		Math.abs(toOklch(shown?.shown as string)[2] - toOklch("#ffd43b")[2]) < 8,
	);
});

test("the stylesheet holds only computed colours, for light and for .dark", () => {
	const css = eventThemeCss(
		{ fill: "linear", color: "#f76707", color2: "#c2255c", angle: 90 },
		"[data-event-theme]",
	);
	assert.match(css, /^\[data-event-theme\]\{--stamp:#[0-9a-f]{6};/);
	assert.match(css, /\.dark \[data-event-theme\]\{/);
	assert.match(
		css,
		/--stamp-fill:linear-gradient\(90deg, #[0-9a-f]{6}, #[0-9a-f]{6}\);/,
	);
	assert.doesNotMatch(css, /[<>@\\]|url\(/);
});

test("Match poster picks the vivid colour, not the dark background", () => {
	const px = (hex: string, n: number) => {
		const v = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
		return Array.from({ length: n }, () => [...v, 255]).flat();
	};
	// Mostly near-black with a dull grey, a little violet.
	const rgba = [
		...px("#141022", 3000),
		...px("#808080", 800),
		...px("#7048e8", 200),
	];
	const hue = toOklch(posterColour(rgba) as string)[2];
	assert.ok(Math.abs(hue - toOklch("#7048e8")[2]) < 10, String(hue));
	assert.equal(
		posterColour([...px("#000000", 50), ...px("#ffffff", 50)]),
		null,
	);
});
