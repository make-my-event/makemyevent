"use client";

import {
	CERT_LINE_HEIGHT,
	CERT_WIDTH,
	type CertFont,
	type CertificateDesign,
	type CertTextLayer,
	type CertValues,
	certLayerText,
	type PassCode,
	sheetHeight,
} from "@makemyevent/core";
import { CERT_FONT_FAMILY } from "@/lib/certificate-fonts";
import { fitLayer, imageAddress } from "./certificate-sheet";

/**
 * A certificate drawn onto a canvas at print size, for the guest's
 * downloads: the same layers, fitted by the same rule, as the sheet shows
 * in SVG (certificate-sheet.tsx). Done in the browser, with the faces the
 * page already loaded, so the download is what the guest sees.
 *
 * The design's own pixels set the size, up to A4 at 300 dpi on the long
 * side; past that a file only grows.
 */

const MAX_LONG = 3508;
/** The QR's tile and modules: ink on surface, as everywhere (qr.ts). */
const CODE_DARK = "#1b1a18";
const CODE_LIGHT = "#fefdfc";

function load(src: string): Promise<HTMLImageElement> {
	return new Promise((resolve, reject) => {
		const image = new Image();
		// The media bucket answers any origin, so the canvas stays readable.
		image.crossOrigin = "anonymous";
		image.decoding = "async";
		image.onload = () => resolve(image);
		image.onerror = () => reject(new Error("image"));
		image.src = src;
	});
}

function drawText(
	ctx: CanvasRenderingContext2D,
	layer: CertTextLayer,
	text: string,
) {
	const fitted = fitLayer(layer, text);
	const step = fitted.size * CERT_LINE_HEIGHT;
	const box = Math.ceil(layer.size * CERT_LINE_HEIGHT * layer.lines);
	const top = layer.y + (box - step * fitted.lines.length) / 2;
	const x =
		layer.align === "left"
			? layer.x
			: layer.align === "right"
				? layer.x + layer.width
				: layer.x + layer.width / 2;
	ctx.font = `${layer.bold ? 700 : 400} ${fitted.size}px ${CERT_FONT_FAMILY[layer.font as CertFont]}`;
	ctx.fillStyle = layer.colour;
	ctx.textAlign = layer.align;
	ctx.textBaseline = "middle";
	fitted.lines.forEach((line, i) => {
		ctx.fillText(line, x, top + step * i + step / 2);
	});
}

export async function drawCertificate(
	design: CertificateDesign,
	values: CertValues,
	mediaBase: string,
	code: PassCode,
): Promise<HTMLCanvasElement> {
	const image = design.image;
	if (!image) throw new Error("No design");
	const height = sheetHeight(image);
	const long = Math.min(MAX_LONG, Math.max(image.width, image.height));
	const pixelWidth =
		image.width >= image.height
			? long
			: Math.round((long * image.width) / image.height);
	const scale = pixelWidth / CERT_WIDTH;

	const pictures = design.layers.flatMap((l) =>
		l.kind === "picture" ? [l.path] : [],
	);
	const [base, ...loaded] = await Promise.all([
		load(imageAddress(mediaBase, image.path)),
		...pictures.map((p) => load(imageAddress(mediaBase, p))),
	]);
	const byPath = new Map(pictures.map((p, i) => [p, loaded[i]]));

	const canvas = document.createElement("canvas");
	canvas.width = pixelWidth;
	canvas.height = Math.round(height * scale);
	const ctx = canvas.getContext("2d");
	if (!ctx) throw new Error("No canvas");
	ctx.scale(scale, scale);
	ctx.imageSmoothingQuality = "high";
	ctx.drawImage(base as HTMLImageElement, 0, 0, CERT_WIDTH, height);

	for (const layer of design.layers) {
		if (layer.kind === "picture") {
			const picture = byPath.get(layer.path);
			if (!picture) continue;
			// Fitted inside its box, as preserveAspectRatio="xMidYMid meet".
			const fit = Math.min(
				layer.width / picture.naturalWidth,
				layer.height / picture.naturalHeight,
			);
			const w = picture.naturalWidth * fit;
			const h = picture.naturalHeight * fit;
			ctx.drawImage(
				picture,
				layer.x + (layer.width - w) / 2,
				layer.y + (layer.height - h) / 2,
				w,
				h,
			);
		} else if (layer.kind === "qr") {
			const unit = layer.size / (code.modules + 4);
			ctx.fillStyle = CODE_LIGHT;
			ctx.beginPath();
			ctx.roundRect(layer.x, layer.y, layer.size, layer.size, 6);
			ctx.fill();
			ctx.save();
			ctx.translate(layer.x + 2 * unit, layer.y + 2 * unit);
			ctx.scale(unit, unit);
			ctx.fillStyle = CODE_DARK;
			ctx.fill(new Path2D(code.path));
			ctx.restore();
		} else {
			drawText(ctx, layer, certLayerText(layer, values));
		}
	}
	return canvas;
}

export function canvasBlob(
	canvas: HTMLCanvasElement,
	type: "image/png" | "image/jpeg",
	quality?: number,
): Promise<Blob> {
	return new Promise((resolve, reject) => {
		canvas.toBlob(
			(blob) => (blob ? resolve(blob) : reject(new Error("blob"))),
			type,
			quality,
		);
	});
}
