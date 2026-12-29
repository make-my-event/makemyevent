"use client";

import {
	type EventTheme,
	eventTheme,
	posterColour,
	themeModeBase,
	type ThemeVariables,
} from "@makemyevent/core";
import { type CSSProperties, useEffect, useId, useState } from "react";
import base from "./schedule-venue.module.css";
import styles from "./theme-card.module.css";
import type { ThemeDraft } from "./theme-draft";

const FILLS: { value: ThemeDraft["fill"]; label: string }[] = [
	{ value: "default", label: "Default" },
	{ value: "solid", label: "Solid" },
	{ value: "linear", label: "Linear" },
	{ value: "radial", label: "Radial" },
];

const HEX = /^#?[0-9a-fA-F]{6}$/;
const asHex = (v: string) => `#${v.replace("#", "").toLowerCase()}`;

/**
 * Page colour: the organizer's colour or gradient for their public event
 * page (design-spec.md, Event page colour). The preview uses the same
 * colours the page will, made readable by core eventTheme.
 *
 *   Fill   (Default)(Solid)(Linear)(Radial)     ┌ preview ┐ ┌ preview ┐
 *   Colour [■][#7048E8 ]  [Match poster]       │  light  │ │  dark   │
 *   Second [■][#0B7285 ]  Angle ──●── 135°     └─────────┘ └─────────┘
 *   Shown as #5F3BD6 in light mode so text stays readable.
 */
export function ThemeCard({
	value,
	onChange,
	posterUrl,
	error,
}: {
	value: ThemeDraft;
	onChange: (next: ThemeDraft) => void;
	/** The poster's small image, for Match poster; null without one. */
	posterUrl: string | null;
	error: string | null;
}) {
	const id = useId();
	const set = (next: Partial<ThemeDraft>) => onChange({ ...value, ...next });
	const on = value.fill !== "default";
	const gradient = value.fill === "linear" || value.fill === "radial";
	const theme: EventTheme | null = on
		? {
				fill: value.fill as EventTheme["fill"],
				color: value.color,
				color2: gradient ? value.color2 : null,
				angle: value.fill === "linear" ? value.angle : null,
			}
		: null;
	const result = eventTheme(theme);
	const [matching, setMatching] = useState<"idle" | "busy" | "none">("idle");

	// Which picks the page shows differently, and in which mode.
	const notes = result
		? (["light", "dark"] as const).flatMap((mode) =>
				result.colours[mode]
					.filter((c) => c.adjusted)
					.map((c) => ({ mode, ...c })),
			)
		: [];

	async function matchPoster() {
		if (!posterUrl) return;
		setMatching("busy");
		try {
			const img = new Image();
			img.crossOrigin = "anonymous";
			img.src = posterUrl;
			await img.decode();
			const canvas = document.createElement("canvas");
			canvas.width = 64;
			canvas.height = 64;
			const ctx = canvas.getContext("2d", { willReadFrequently: true });
			if (!ctx) throw new Error("no canvas");
			ctx.drawImage(img, 0, 0, 64, 64);
			const found = posterColour(ctx.getImageData(0, 0, 64, 64).data);
			if (!found) {
				setMatching("none");
				return;
			}
			set({
				color: found,
				fill: value.fill === "default" ? "solid" : value.fill,
			});
			setMatching("idle");
		} catch {
			setMatching("none");
		}
	}

	return (
		<section
			className={`${base.panel} ${styles.panel}`}
			aria-labelledby={`${id}title`}
		>
			<div className={base.panelHead}>
				<h3 className={base.panelTitle} id={`${id}title`}>
					Page colour
				</h3>
				<p className={base.panelLead}>Your event page’s own colour</p>
			</div>

			<div className={`${base.card} ${styles.card}`}>
				<div className={styles.controls}>
					<fieldset className={base.formatSet}>
						<legend className={base.label}>Fill</legend>
						<div className={`${base.segments} ${styles.fills}`}>
							{FILLS.map((fill) => (
								<label key={fill.value} className={base.segment}>
									<input
										type="radio"
										name={`${id}fill`}
										value={fill.value}
										checked={value.fill === fill.value}
										onChange={() => set({ fill: fill.value })}
										className={base.segmentInput}
									/>
									<span className={base.segmentText}>{fill.label}</span>
								</label>
							))}
						</div>
					</fieldset>

					{on ? (
						<>
							<ColourField
								label={gradient ? "First colour" : "Colour"}
								value={value.color}
								onChange={(color) => set({ color })}
							/>
							{gradient ? (
								<ColourField
									label="Second colour"
									value={value.color2}
									onChange={(color2) => set({ color2 })}
								/>
							) : null}
							{value.fill === "linear" ? (
								<div className={base.field}>
									<label className={base.label} htmlFor={`${id}angle`}>
										Angle
									</label>
									<div className={styles.angleRow}>
										<input
											id={`${id}angle`}
											type="range"
											min={0}
											max={359}
											step={1}
											value={value.angle}
											onChange={(e) => set({ angle: Number(e.target.value) })}
											className={styles.range}
										/>
										<output
											htmlFor={`${id}angle`}
											className={styles.angleValue}
										>
											{value.angle}°
										</output>
									</div>
								</div>
							) : null}
						</>
					) : (
						<p className={base.hint}>
							The page uses makemyevent’s green. Pick a fill to use your own
							colour.
						</p>
					)}

					{posterUrl ? (
						<div className={styles.match}>
							<button
								type="button"
								className={styles.secondary}
								onClick={matchPoster}
								disabled={matching === "busy"}
							>
								{matching === "busy" ? "Reading poster…" : "Match poster"}
							</button>
							<p className={base.hint} aria-live="polite">
								{matching === "none"
									? "No clear colour in the poster. Pick one instead."
									: "Takes the poster’s main colour."}
							</p>
						</div>
					) : null}

					<div aria-live="polite">
						{notes.length > 0 ? (
							<ul className={styles.notes}>
								{notes.map((n) => (
									<li key={`${n.mode}${n.picked}`}>
										<span
											className={styles.dot}
											style={{ background: n.shown }}
											aria-hidden="true"
										/>
										{n.picked.toUpperCase()} is shown as {n.shown.toUpperCase()}{" "}
										in {n.mode} mode, so text stays readable.
									</li>
								))}
							</ul>
						) : on ? (
							<p className={base.hint}>Reads well in light and dark mode.</p>
						) : null}
					</div>
					{error ? (
						<p className={`${base.hint} ${base.error}`} role="alert">
							{error}
						</p>
					) : null}
				</div>

				{result ? (
					<div className={styles.previews}>
						<Preview vars={result.light} mode="light" />
						<Preview vars={result.dark} mode="dark" />
					</div>
				) : null}
			</div>
		</section>
	);
}

/** A colour chart and the same colour as a code, kept in step. */
function ColourField({
	label,
	value,
	onChange,
}: {
	label: string;
	value: string;
	onChange: (hex: string) => void;
}) {
	const id = useId();
	const [text, setText] = useState(value.toUpperCase());
	// A pick from the chart, or Match poster, shows in the code field.
	useEffect(() => {
		setText((current) =>
			HEX.test(current) && asHex(current) === value
				? current
				: value.toUpperCase(),
		);
	}, [value]);
	const bad = !HEX.test(text);

	return (
		<div className={base.field}>
			<label className={base.label} htmlFor={`${id}code`}>
				{label}
			</label>
			<div className={styles.colourRow}>
				<input
					type="color"
					value={value}
					onChange={(e) => onChange(e.target.value.toLowerCase())}
					className={styles.swatch}
					aria-label={`${label} chart`}
				/>
				<input
					id={`${id}code`}
					className={`${base.input} ${styles.code}`}
					value={text}
					onChange={(e) => {
						setText(e.target.value);
						if (HEX.test(e.target.value.trim()))
							onChange(asHex(e.target.value.trim()));
					}}
					onBlur={() => setText(value.toUpperCase())}
					spellCheck={false}
					autoComplete="off"
					maxLength={7}
					aria-invalid={bad || undefined}
					aria-describedby={bad ? `${id}tip` : undefined}
				/>
			</div>
			{bad ? (
				<p className={base.hint} id={`${id}tip`}>
					A colour code has 6 characters, like #1F7A4D.
				</p>
			) : null}
		</div>
	);
}

/**
 * A slice of the event page in one mode, whichever mode the dashboard is
 * in: the wash, a card, a selected ticket, a link and the main button.
 */
function Preview({
	vars,
	mode,
}: {
	vars: ThemeVariables;
	mode: "light" | "dark";
}) {
	return (
		<div
			className={styles.preview}
			style={{ ...themeModeBase(mode), ...vars } as CSSProperties}
			aria-label={mode === "light" ? "Light mode" : "Dark mode"}
			role="img"
		>
			<div className={styles.previewCard}>
				<span className={styles.previewTitle}>Register</span>
				<span className={styles.previewTicket}>
					<span className={styles.previewRadio} />
					Early bird
					<span className={styles.previewBadge}>20% OFF</span>
				</span>
				<span className={styles.previewLink}>Read the schedule</span>
				<span className={styles.previewButton}>Pay ₹749</span>
			</div>
		</div>
	);
}
