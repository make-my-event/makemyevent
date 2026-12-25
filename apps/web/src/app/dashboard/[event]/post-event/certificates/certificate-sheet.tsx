"use client";

import {
	CERT_LINE_HEIGHT,
	CERT_WIDTH,
	type CertFont,
	type CertificateDesign,
	type CertLayer,
	type CertTextLayer,
	type CertValues,
	certLayerText,
	codeMarkup,
	type FittedText,
	fitText,
	type PassCode,
	SAMPLE_CODE,
	sheetHeight,
} from "@makemyevent/core";
import { useEffect, useState } from "react";
import { CERT_FONT_FAMILY } from "@/lib/certificate-fonts";

/**
 * A certificate as one guest gets it: the organizer's design, and each
 * layer on it. Drawn in SVG in the sheet's own units (1600 wide), so it is
 * the same at every size: a thumbnail, the editor, the guest's page. Text
 * is fitted with the faces it is set in (fitText), the same rule the
 * printed copy follows.
 */

let canvas: CanvasRenderingContext2D | null = null;

/** Measures with the real face, once it has loaded. */
function measurer(layer: CertTextLayer) {
	canvas ??= document.createElement("canvas").getContext("2d");
	const family = CERT_FONT_FAMILY[layer.font];
	return (text: string, size: number) => {
		if (!canvas) return text.length * size * 0.55;
		canvas.font = `${layer.bold ? 700 : 400} ${size}px ${family}`;
		return canvas.measureText(text).width;
	};
}

/** How a layer's words are set; before the browser can measure, as they are. */
export function fitLayer(layer: CertTextLayer, text: string): FittedText {
	if (typeof document === "undefined")
		return { size: layer.size, lines: text ? [text] : [], over: false };
	return fitText(text, layer, measurer(layer));
}

/**
 * True once every certificate face has loaded, so text is measured with the
 * face it is drawn in (a fallback face is a different width).
 */
export function useCertFonts(): boolean {
	const [ready, setReady] = useState(false);
	useEffect(() => {
		let live = true;
		const faces = Object.values(CERT_FONT_FAMILY) as string[];
		Promise.all(
			faces.flatMap((family) => [
				document.fonts.load(`400 40px ${family}`),
				document.fonts.load(`700 40px ${family}`),
			]),
		)
			.catch(() => {})
			.then(() => {
				if (live) setReady(true);
			});
		return () => {
			live = false;
		};
	}, []);
	return ready;
}

export function imageAddress(mediaBase: string, path: string): string {
	return `${mediaBase}${path.split("/").map(encodeURIComponent).join("/")}`;
}

const ANCHOR = { left: "start", center: "middle", right: "end" } as const;

function TextLayer({ layer, text }: { layer: CertTextLayer; text: string }) {
	const fitted = fitLayer(layer, text);
	const step = fitted.size * CERT_LINE_HEIGHT;
	const box = Math.ceil(layer.size * CERT_LINE_HEIGHT * layer.lines);
	// The lines sit in the middle of the box, whatever size they came out.
	const top = layer.y + (box - step * fitted.lines.length) / 2;
	const x =
		layer.align === "left"
			? layer.x
			: layer.align === "right"
				? layer.x + layer.width
				: layer.x + layer.width / 2;
	return (
		<text
			fontFamily={CERT_FONT_FAMILY[layer.font as CertFont]}
			fontSize={fitted.size}
			fontWeight={layer.bold ? 700 : 400}
			fill={layer.colour}
			textAnchor={ANCHOR[layer.align]}
		>
			{fitted.lines.map((line, i) => (
				<tspan
					// Lines of one value, in order; never reordered.
					// biome-ignore lint/suspicious/noArrayIndexKey: see above
					key={i}
					x={x}
					y={top + step * i + step / 2}
					dominantBaseline="central"
				>
					{line}
				</tspan>
			))}
		</text>
	);
}

/** One layer, drawn. */
export function SheetLayer({
	layer,
	values,
	mediaBase,
	code = SAMPLE_CODE,
}: {
	layer: CertLayer;
	values: CertValues;
	mediaBase: string;
	/** The QR's modules: the guest's own link, or a sample. */
	code?: PassCode | undefined;
}) {
	if (layer.kind === "picture")
		return (
			<image
				href={imageAddress(mediaBase, layer.path)}
				x={layer.x}
				y={layer.y}
				width={layer.width}
				height={layer.height}
				preserveAspectRatio="xMidYMid meet"
			/>
		);
	if (layer.kind === "qr")
		return (
			<g
				// Our own drawing of a code's modules; no input reaches it.
				// biome-ignore lint/security/noDangerouslySetInnerHtml: see above
				dangerouslySetInnerHTML={{
					__html: codeMarkup(
						{ id: "qr", kind: "qr", x: layer.x, y: layer.y, size: layer.size },
						code,
					),
				}}
			/>
		);
	return <TextLayer layer={layer} text={certLayerText(layer, values)} />;
}

/** The whole certificate, for a thumbnail or a preview. */
export function CertificateSheet({
	design,
	values,
	mediaBase,
	label,
	className,
	code,
}: {
	design: CertificateDesign;
	values: CertValues;
	mediaBase: string;
	label: string;
	className?: string | undefined;
	code?: PassCode | undefined;
}) {
	useCertFonts();
	if (!design.image) return null;
	const height = sheetHeight(design.image);
	return (
		<svg
			className={className}
			viewBox={`0 0 ${CERT_WIDTH} ${height}`}
			role="img"
			aria-label={label}
		>
			<image
				href={imageAddress(mediaBase, design.image.path)}
				width={CERT_WIDTH}
				height={height}
				preserveAspectRatio="none"
			/>
			{design.layers.map((layer) => (
				<SheetLayer
					key={layer.id}
					layer={layer}
					values={values}
					mediaBase={mediaBase}
					code={code}
				/>
			))}
		</svg>
	);
}
