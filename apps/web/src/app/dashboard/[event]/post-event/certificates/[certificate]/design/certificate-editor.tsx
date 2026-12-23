"use client";

import {
	CERT_FIELD_GROUPS,
	CERT_FIELD_LABELS,
	CERT_FONT_NAMES,
	CERT_FONTS,
	CERT_LAYERS_MAX,
	CERT_LINES_MAX,
	CERT_NAME_FONT,
	CERT_OWN_TEXT_MAX,
	CERT_PICTURES_MAX,
	CERT_QR_MAX,
	CERT_QR_MIN,
	CERT_SAFE,
	CERT_SHARP_PX,
	CERT_SMALL_FONT,
	CERT_TEXT_MAX,
	CERT_TEXT_MIN,
	CERT_WIDTH,
	type CertField,
	type CertFont,
	type CertificateDesign,
	type CertLayer,
	type CertTextLayer,
	type CertTextSource,
	type CertValues,
	certLayerBox,
	certLayerText,
	clampCertLayer,
	firstNameLayer,
	PERSON_NAME_MAX,
	sheetHeight,
} from "@makemyevent/core";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
	useTransition,
} from "react";
import {
	DuplicateIcon,
	ImageIcon,
	PlusIcon,
	TrashIcon,
	UploadIcon,
} from "@/components/icons";
import { PickMenu } from "@/components/ui/pick-menu";
import { SaveBar, type SaveMessage } from "@/components/ui/save-bar";
import { useDraft } from "@/components/ui/use-draft";
import { postWithProgress } from "@/lib/upload-progress";
import { useUnsavedChanges } from "../../../../unsaved-changes";
import { saveCertificateDesign } from "../../actions";
import {
	fitLayer,
	imageAddress,
	SheetLayer,
	useCertFonts,
} from "../../certificate-sheet";
import styles from "./certificate-editor.module.css";

type Question = { id: string; label: string };
export type PreviewGuest = { id: string; name: string; values: CertValues };

/** What the media route takes; under the host's 4.5 MB body limit. */
const ACCEPT = "image/jpeg,image/png,image/webp";
const UPLOAD_MAX = 4 * 1024 * 1024;
/** How long "Removed … Undo" stays. */
const UNDO_MS = 6000;
/** Close enough to the middle to snap to it, in sheet units. */
const SNAP = 12;
/** The longest a name can be (PERSON_NAME_MAX), to try the worst case. */
const LONGEST_NAME = "Venkata Satya Sri Subrahmanyam Lakshminarayana Rao";
const INK = "#1b1a18";

const same = (a: CertificateDesign, b: CertificateDesign) =>
	JSON.stringify(a) === JSON.stringify(b);

function newId(design: CertificateDesign): string {
	const taken = new Set(design.layers.map((l) => l.id));
	for (;;) {
		const id = Math.random().toString(36).slice(2, 8);
		if (!taken.has(id) && id !== "qr") return id;
	}
}

function sourceKey(source: CertTextSource): string {
	return source.type === "field"
		? `field:${source.field}`
		: source.type === "question"
			? `question:${source.fieldId}`
			: "own";
}

function sourceFrom(key: string, previous?: CertTextSource): CertTextSource {
	if (key.startsWith("field:"))
		return { type: "field", field: key.slice(6) as CertField };
	if (key.startsWith("question:"))
		return { type: "question", fieldId: key.slice(9) };
	return {
		type: "own",
		text: previous?.type === "own" ? previous.text : "Your words",
	};
}

function layerName(layer: CertLayer, questions: Question[]): string {
	if (layer.kind === "qr") return "Verify code";
	if (layer.kind === "picture") return "Picture";
	const s = layer.source;
	if (s.type === "field") return CERT_FIELD_LABELS[s.field];
	if (s.type === "question")
		return (
			questions.find((q) => q.id === s.fieldId)?.label ?? "A removed question"
		);
	return `“${s.text}”`;
}

const KIND_TAG = { text: "Aa", picture: "IMG", qr: "QR" } as const;

type Upload = {
	path: string;
	width: number;
	height: number;
	opaque: boolean;
};

async function upload(
	eventId: string,
	kind: "cert" | "cert-picture",
	file: File,
	onProgress: (share: number) => void,
): Promise<Upload | string> {
	if (!ACCEPT.split(",").includes(file.type))
		return "Use a JPG, PNG or WebP image. Export a PDF design as PNG first.";
	if (file.size > UPLOAD_MAX)
		return `That file is ${(file.size / 1048576).toFixed(1)} MB. Use one under 4 MB: a JPG is usually small enough.`;
	try {
		const body = new FormData();
		body.set("kind", kind);
		body.set("file", file);
		const response = await postWithProgress(
			`/api/events/${eventId}/media`,
			body,
			onProgress,
		);
		const { path, width, height, opaque, error } = response.json;
		if (
			!response.ok ||
			typeof path !== "string" ||
			typeof width !== "number" ||
			typeof height !== "number"
		)
			return typeof error === "string"
				? error
				: "That upload did not work. Try again.";
		return { path, width, height, opaque: opaque === true };
	} catch {
		return "You seem to be offline. Try again when you are connected.";
	}
}

/**
 * The certificate design editor, as the pass design editor: the
 * organizer's design on a cutting mat, what is placed on it beside.
 *
 *   [ Back to Certificates ]  Certificate design: Participation [Edit | Preview]
 *   ┌ the design, 1600 wide, safe area dashed ┐ ┌ Layers [Add text ▾][Picture] ┐
 *   │        [Duplicate | Remove]             │ │ Aa Guest name            🗑 │
 *   │          Asha Rao                       │ │ IMG Picture              🗑 │
 *   └─────────────────────────────────────────┘ ├ Settings ─────────────────── ┤
 *   Shown with [Asha Rao ▾]  □ The longest name  └─────────────────────────────┘
 *   Your design  [thumb]  3508 × 2480 px  [Replace design]
 *
 * Layers move by dragging, by the arrow keys (Shift for 10), or by typing
 * their position: dragging is never the only way. A layer goes by its bin,
 * Remove above it, or the Delete key, and Undo brings it back.
 */
export function CertificateEditor({
	eventId,
	certificateId,
	name,
	backHref,
	saved: server,
	mediaBase,
	sample,
	guests,
	questions,
}: {
	eventId: string;
	certificateId: string;
	name: string;
	backHref: string;
	saved: CertificateDesign;
	mediaBase: string;
	sample: CertValues;
	guests: PreviewGuest[];
	questions: Question[];
}) {
	const router = useRouter();
	const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
	const fontsReady = useCertFonts();
	const { saved, setSaved, draft, setDraft, dirty } = useDraft(server, same);
	const [selectedId, setSelectedId] = useState<string | null>(
		server.layers[0]?.id ?? null,
	);
	const [preview, setPreview] = useState(false);
	const [guestId, setGuestId] = useState<string>(guests[0]?.id ?? "");
	const [longest, setLongest] = useState(false);
	const [message, setMessage] = useState<SaveMessage>({
		tone: "plain",
		text: "",
	});
	const [pending, startTransition] = useTransition();
	const [uploading, setUploading] = useState<{
		kind: "design" | "picture";
		share: number;
	} | null>(null);
	const [uploadError, setUploadError] = useState<string | null>(null);
	const [dragOver, setDragOver] = useState(false);
	// Pictures known to have no transparent pixel: they show as a box.
	const [solid, setSolid] = useState<ReadonlySet<string>>(new Set());
	const [undo, setUndo] = useState<{
		layer: CertLayer;
		index: number;
		label: string;
	} | null>(null);
	const [moving, setMoving] = useState(false);
	const [snap, setSnap] = useState<{ v: boolean; h: boolean }>({
		v: false,
		h: false,
	});
	const designFile = useRef<HTMLInputElement>(null);
	const pictureFile = useRef<HTMLInputElement>(null);
	const replacing = useRef<string | null>(null);
	const svgRef = useRef<SVGSVGElement>(null);
	const drag = useRef<{
		id: string;
		mode: "move" | "size";
		dx: number;
		dy: number;
		start: CertLayer;
		pointer: number;
	} | null>(null);

	const image = draft.image;
	const height = image ? sheetHeight(image) : 0;
	const selected = draft.layers.find((l) => l.id === selectedId) ?? null;
	const pictures = draft.layers.filter((l) => l.kind === "picture").length;
	const full = draft.layers.length >= CERT_LAYERS_MAX;

	const shown: CertValues = useMemo(() => {
		const guest = guests.find((g) => g.id === guestId)?.values ?? sample;
		return longest ? { ...guest, guest_name: LONGEST_NAME } : guest;
	}, [guests, guestId, sample, longest]);

	// Undo only for a while; then the note goes.
	useEffect(() => {
		if (!undo) return;
		const t = window.setTimeout(() => setUndo(null), UNDO_MS);
		return () => window.clearTimeout(t);
	}, [undo]);

	function change(next: (d: CertificateDesign) => CertificateDesign) {
		setDraft((d) => next(d));
		setMessage({ tone: "plain", text: "" });
	}

	function updateLayer(id: string, patch: (l: CertLayer) => CertLayer) {
		change((d) => ({
			...d,
			layers: d.layers.map((l) =>
				l.id === id ? clampCertLayer(patch(l), height) : l,
			),
		}));
	}

	function addLayer(layer: CertLayer) {
		change((d) => ({
			...d,
			layers: [...d.layers, clampCertLayer(layer, height)],
		}));
		setSelectedId(layer.id);
		setUndo(null);
	}

	function removeLayer(id: string) {
		const index = draft.layers.findIndex((l) => l.id === id);
		const layer = draft.layers[index];
		if (!layer) return;
		change((d) => ({ ...d, layers: d.layers.filter((l) => l.id !== id) }));
		setSelectedId(null);
		setUndo({ layer, index, label: layerName(layer, questions) });
	}

	function restore() {
		if (!undo) return;
		const { layer, index } = undo;
		change((d) => {
			const layers = [...d.layers];
			layers.splice(Math.min(index, layers.length), 0, layer);
			return { ...d, layers };
		});
		setSelectedId(layer.id);
		setUndo(null);
	}

	function duplicate(id: string) {
		const layer = draft.layers.find((l) => l.id === id);
		if (!layer || layer.kind === "qr" || full) return;
		if (layer.kind === "picture" && pictures >= CERT_PICTURES_MAX) return;
		const box = certLayerBox(layer);
		addLayer({ ...layer, id: newId(draft), y: layer.y + box.height + 16 });
	}

	function addText(key: string) {
		if (full) return;
		const source = sourceFrom(key);
		const isName = source.type === "field" && source.field === "guest_name";
		const last = [...draft.layers]
			.reverse()
			.find((l): l is CertTextLayer => l.kind === "text");
		const base = isName ? firstNameLayer(height) : null;
		const width = base?.width ?? 600;
		const size = base?.size ?? 32;
		addLayer({
			id: newId(draft),
			kind: "text",
			source,
			x: Math.round((CERT_WIDTH - width) / 2),
			y: base?.y ?? Math.round(height / 2 - size),
			width,
			size,
			font: isName ? CERT_NAME_FONT : CERT_SMALL_FONT,
			bold: false,
			align: "center",
			lines: base?.lines ?? 1,
			colour: last?.colour ?? INK,
		});
	}

	function addCode() {
		if (full || draft.layers.some((l) => l.kind === "qr")) return;
		const size = 120;
		addLayer({
			id: "qr",
			kind: "qr",
			x: CERT_SAFE + 60,
			y: height - CERT_SAFE - 60 - size,
			size,
		});
	}

	async function uploadDesign(file: File | undefined) {
		if (!file) return;
		setUploadError(null);
		setUploading({ kind: "design", share: 0 });
		const result = await upload(eventId, "cert", file, (share) =>
			setUploading({ kind: "design", share }),
		);
		setUploading(null);
		if (typeof result === "string") {
			setUploadError(result);
			return;
		}
		const next = {
			path: result.path,
			width: result.width,
			height: result.height,
		};
		const nextHeight = sheetHeight(next);
		change((d) => {
			// Replacing keeps everything placed, moved inside the new shape.
			const layers =
				d.layers.length > 0
					? d.layers.map((l) => clampCertLayer(l, nextHeight))
					: [firstNameLayer(nextHeight)];
			return { image: next, layers };
		});
		if (draft.layers.length === 0) setSelectedId("name");
	}

	async function uploadPicture(file: File | undefined) {
		if (!file) return;
		const into = replacing.current;
		replacing.current = null;
		setUploadError(null);
		setUploading({ kind: "picture", share: 0 });
		const result = await upload(eventId, "cert-picture", file, (share) =>
			setUploading({ kind: "picture", share }),
		);
		setUploading(null);
		if (typeof result === "string") {
			setUploadError(result);
			return;
		}
		if (result.opaque) setSolid((s) => new Set(s).add(result.path));
		const ratio = result.height / result.width;
		const existing = into
			? draft.layers.find((l) => l.id === into && l.kind === "picture")
			: undefined;
		if (existing && existing.kind === "picture") {
			updateLayer(existing.id, (l) =>
				l.kind === "picture"
					? {
							...l,
							path: result.path,
							height: Math.max(8, Math.round(l.width * ratio)),
						}
					: l,
			);
			setSelectedId(existing.id);
			return;
		}
		if (full || pictures >= CERT_PICTURES_MAX) return;
		const width = Math.min(280, Math.round(280 / Math.max(1, ratio)));
		addLayer({
			id: newId(draft),
			kind: "picture",
			path: result.path,
			x: Math.round((CERT_WIDTH - width) / 2),
			y: Math.round(height * 0.7),
			width,
			height: Math.max(8, Math.round(width * ratio)),
		});
	}

	/** A point on screen, in sheet units. */
	function toSheet(clientX: number, clientY: number) {
		const ctm = svgRef.current?.getScreenCTM();
		if (!ctm) return { x: 0, y: 0 };
		const p = new DOMPoint(clientX, clientY).matrixTransform(ctm.inverse());
		return { x: p.x, y: p.y };
	}

	function onPointerDown(
		e: React.PointerEvent,
		layer: CertLayer,
		mode: "move" | "size",
	) {
		if (preview || e.button !== 0) return;
		e.preventDefault();
		e.stopPropagation();
		setSelectedId(layer.id);
		(e.currentTarget as Element).setPointerCapture(e.pointerId);
		const at = toSheet(e.clientX, e.clientY);
		drag.current = {
			id: layer.id,
			mode,
			dx: at.x - layer.x,
			dy: at.y - layer.y,
			start: layer,
			pointer: e.pointerId,
		};
		setMoving(true);
	}

	function onPointerMove(e: React.PointerEvent) {
		const d = drag.current;
		if (!d || d.pointer !== e.pointerId) return;
		const at = toSheet(e.clientX, e.clientY);
		if (d.mode === "size") {
			const s = d.start;
			updateLayer(d.id, (l) => {
				if (l.kind === "qr" && s.kind === "qr") {
					const size = Math.round(
						Math.max(at.x - s.x, at.y - s.y, CERT_QR_MIN),
					);
					return { ...l, size: Math.min(CERT_QR_MAX, size) };
				}
				if (l.kind === "picture" && s.kind === "picture") {
					const width = Math.round(
						Math.min(
							CERT_WIDTH - 2 * CERT_SAFE - l.x,
							Math.max(40, at.x - l.x),
						),
					);
					return {
						...l,
						width,
						height: Math.max(8, Math.round((width * s.height) / s.width)),
					};
				}
				if (l.kind === "text")
					return {
						...l,
						width: Math.round(
							Math.min(
								CERT_WIDTH - 2 * CERT_SAFE - l.x,
								Math.max(60, at.x - l.x),
							),
						),
					};
				return l;
			});
			return;
		}
		const box = certLayerBox(d.start);
		let x = at.x - d.dx;
		let y = at.y - d.dy;
		const v = Math.abs(x + box.width / 2 - CERT_WIDTH / 2) < SNAP;
		const h = Math.abs(y + box.height / 2 - height / 2) < SNAP;
		if (v) x = CERT_WIDTH / 2 - box.width / 2;
		if (h) y = height / 2 - box.height / 2;
		setSnap({ v, h });
		updateLayer(d.id, (l) => ({ ...l, x: Math.round(x), y: Math.round(y) }));
	}

	function onPointerUp(e: React.PointerEvent) {
		if (drag.current?.pointer !== e.pointerId) return;
		drag.current = null;
		setMoving(false);
		setSnap({ v: false, h: false });
	}

	function onLayerKey(e: React.KeyboardEvent, layer: CertLayer) {
		const step = e.shiftKey ? 10 : 1;
		const moves: Record<string, [number, number]> = {
			ArrowLeft: [-step, 0],
			ArrowRight: [step, 0],
			ArrowUp: [0, -step],
			ArrowDown: [0, step],
		};
		const move = moves[e.key];
		if (move) {
			e.preventDefault();
			updateLayer(layer.id, (l) => ({
				...l,
				x: l.x + move[0],
				y: l.y + move[1],
			}));
		} else if (e.key === "Delete" || e.key === "Backspace") {
			e.preventDefault();
			removeLayer(layer.id);
		}
	}

	async function save(): Promise<boolean> {
		const result = await saveCertificateDesign(eventId, certificateId, draft);
		if (!result.ok) {
			setMessage({ tone: "error", text: result.message });
			return false;
		}
		setSaved(draft);
		setMessage({ tone: "saved" });
		router.refresh();
		return true;
	}
	useUnsavedChanges(dirty, save);

	const addGroups = [
		...CERT_FIELD_GROUPS.map((g) => ({
			label: g.label,
			options: g.fields.map((f) => ({
				value: `field:${f}`,
				label: CERT_FIELD_LABELS[f],
			})),
		})),
		...(questions.length > 0
			? [
					{
						label: "Form answers",
						options: questions.map((q) => ({
							value: `question:${q.id}`,
							label: q.label,
						})),
					},
				]
			: []),
		{
			label: "Your own words",
			options: [{ value: "own", label: "Your words" }],
		},
	];

	const selectedBox = selected ? certLayerBox(selected) : null;
	const uploadingDesign = uploading?.kind === "design";
	const lowRes =
		image && Math.max(image.width, image.height) < CERT_SHARP_PX
			? `${image.width} × ${image.height}`
			: null;

	return (
		<div className={styles.page}>
			<header className={styles.head}>
				<div className={styles.titleBlock}>
					<Link className={styles.back} href={backHref}>
						Back to Certificates
					</Link>
					<h3 className={styles.title}>Certificate design: {name}</h3>
				</div>
				{image ? (
					<Segmented
						label="View"
						value={preview ? "preview" : "edit"}
						options={[
							{ value: "edit", label: "Edit" },
							{ value: "preview", label: "Preview as a guest" },
						]}
						onChange={(v) => {
							setPreview(v === "preview");
							setUndo(null);
						}}
					/>
				) : null}
			</header>

			<div className={styles.columns} data-single={image ? undefined : true}>
				<section className={styles.stage} aria-label="Certificate">
					{image ? (
						<p className={styles.hint} id={`${uid}hint`}>
							{preview
								? "As the guest gets it, with their own details."
								: "Drag a layer, or select it and use the arrow keys (Shift moves 10)."}
						</p>
					) : null}
					<div className={styles.mat}>
						{image ? (
							<div className={styles.board}>
								{/* biome-ignore lint/a11y/useSemanticElements: an SVG can't be a fieldset; the group names the certificate's layers */}
								<svg
									ref={svgRef}
									className={styles.sheet}
									viewBox={`0 0 ${CERT_WIDTH} ${height}`}
									role="group"
									aria-label={`${name} certificate`}
									aria-describedby={`${uid}hint`}
									data-fonts={fontsReady || undefined}
									onPointerMove={onPointerMove}
									onPointerUp={onPointerUp}
									onPointerCancel={onPointerUp}
									onPointerDown={(e) => {
										if (
											e.target === e.currentTarget ||
											e.target instanceof SVGImageElement
										)
											setSelectedId(null);
									}}
								>
									<image
										href={imageAddress(mediaBase, image.path)}
										width={CERT_WIDTH}
										height={height}
										preserveAspectRatio="none"
									/>
									{draft.layers.map((layer) => (
										<SheetLayer
											key={layer.id}
											layer={layer}
											values={shown}
											mediaBase={mediaBase}
										/>
									))}
									{preview ? null : (
										<>
											<rect
												className={styles.safe}
												data-hidden={moving ? undefined : true}
												x={CERT_SAFE}
												y={CERT_SAFE}
												width={CERT_WIDTH - 2 * CERT_SAFE}
												height={height - 2 * CERT_SAFE}
											/>
											{snap.v ? (
												<line
													className={styles.guide}
													x1={CERT_WIDTH / 2}
													x2={CERT_WIDTH / 2}
													y1={0}
													y2={height}
												/>
											) : null}
											{snap.h ? (
												<line
													className={styles.guide}
													x1={0}
													x2={CERT_WIDTH}
													y1={height / 2}
													y2={height / 2}
												/>
											) : null}
											{draft.layers.map((layer) => {
												const box = certLayerBox(layer);
												return (
													// biome-ignore lint/a11y/useSemanticElements: inside an SVG there is no <button>; a focusable shape with the button role, its keys handled
													<rect
														key={layer.id}
														className={styles.handle}
														data-selected={layer.id === selectedId || undefined}
														x={box.x - 4}
														y={box.y - 4}
														width={box.width + 8}
														height={box.height + 8}
														rx={4}
														vectorEffect="non-scaling-stroke"
														tabIndex={0}
														role="button"
														aria-label={`${layerName(layer, questions)}, at ${layer.x}, ${layer.y}. Arrow keys move it; Delete removes it.`}
														aria-pressed={layer.id === selectedId}
														onPointerDown={(e) =>
															onPointerDown(e, layer, "move")
														}
														onFocus={() => setSelectedId(layer.id)}
														onKeyDown={(e) => onLayerKey(e, layer)}
													/>
												);
											})}
											{selected && selectedBox ? (
												// biome-ignore lint/a11y/noAriaHiddenOnFocusable: a mouse and touch grip, not focusable; the Width and Size boxes do the same by keyboard
												<rect
													className={styles.grip}
													data-kind={selected.kind}
													aria-hidden="true"
													x={selectedBox.x + selectedBox.width - 8}
													y={
														selected.kind === "qr"
															? selectedBox.y + selectedBox.height - 8
															: selectedBox.y + selectedBox.height / 2 - 14
													}
													width={16}
													height={selected.kind === "qr" ? 16 : 28}
													rx={4}
													onPointerDown={(e) =>
														onPointerDown(e, selected, "size")
													}
												/>
											) : null}
										</>
									)}
								</svg>
								{!preview && selected && selectedBox && !moving ? (
									<div
										className={styles.floatBar}
										data-below={selectedBox.y < height * 0.12 || undefined}
										style={{
											left: `${(Math.min(selectedBox.x, CERT_WIDTH - 420) / CERT_WIDTH) * 100}%`,
											top: `${((selectedBox.y < height * 0.12 ? selectedBox.y + selectedBox.height : selectedBox.y) / height) * 100}%`,
										}}
									>
										{selected.kind !== "qr" ? (
											<button
												type="button"
												className={styles.floatButton}
												disabled={
													full ||
													(selected.kind === "picture" &&
														pictures >= CERT_PICTURES_MAX)
												}
												onClick={() => duplicate(selected.id)}
											>
												<DuplicateIcon />
												Duplicate
											</button>
										) : null}
										<button
											type="button"
											className={styles.floatButton}
											data-danger
											onClick={() => removeLayer(selected.id)}
										>
											<TrashIcon />
											Remove
										</button>
									</div>
								) : null}
							</div>
						) : (
							<button
								type="button"
								className={styles.dropZone}
								data-over={dragOver || undefined}
								disabled={uploadingDesign}
								aria-describedby={`${uid}dropnote`}
								onClick={() => designFile.current?.click()}
								onDragOver={(e) => {
									e.preventDefault();
									setDragOver(true);
								}}
								onDragLeave={() => setDragOver(false)}
								onDrop={(e) => {
									e.preventDefault();
									setDragOver(false);
									void uploadDesign(e.dataTransfer.files[0]);
								}}
							>
								<UploadIcon />
								<span className={styles.dropTitle}>
									{uploadingDesign
										? `Uploading… ${Math.round((uploading?.share ?? 0) * 100)}%`
										: "Upload your certificate design"}
								</span>
								<span className={styles.dropBody} id={`${uid}dropnote`}>
									Make it in Canva, Figma or anything else, with blank space
									where each guest's name goes. A JPG, PNG or WebP under 4 MB;
									2480 px or wider prints sharp. Or drop it here.
								</span>
							</button>
						)}
					</div>

					<p className={styles.undoLine} role="status">
						{undo ? (
							<>
								<span>Removed {undo.label}.</span>
								<button type="button" className={styles.undo} onClick={restore}>
									Undo
								</button>
							</>
						) : null}
					</p>
					{uploadError ? (
						<p className={styles.error} role="alert">
							{uploadError}
						</p>
					) : null}

					{image ? (
						<div className={styles.below}>
							<div className={styles.showWith}>
								<label htmlFor={`${uid}guest`}>Shown with</label>
								<select
									id={`${uid}guest`}
									className={styles.select}
									value={guestId}
									disabled={longest}
									onChange={(e) => setGuestId(e.target.value)}
								>
									<option value="">A sample guest</option>
									{guests.map((g) => (
										<option key={g.id} value={g.id}>
											{g.name}
										</option>
									))}
								</select>
								<label className={styles.check}>
									<input
										type="checkbox"
										checked={longest}
										onChange={(e) => setLongest(e.target.checked)}
									/>
									The longest name ({PERSON_NAME_MAX} characters)
								</label>
							</div>
							<div>
								<span className={styles.label}>Your design</span>
								<div className={styles.designRow}>
									{/* biome-ignore lint/performance/noImgElement: our own stored file, already sized; a thumbnail only */}
									<img
										className={styles.designThumb}
										src={imageAddress(mediaBase, image.path)}
										alt=""
									/>
									<span className={styles.designName}>
										<span>Uploaded design</span>
										<span>
											{image.width} × {image.height} px
										</span>
									</span>
									<button
										type="button"
										className={styles.secondary}
										disabled={uploadingDesign}
										onClick={() => designFile.current?.click()}
									>
										{uploadingDesign
											? `Uploading… ${Math.round((uploading?.share ?? 0) * 100)}%`
											: "Replace design"}
									</button>
								</div>
								<p className={styles.note}>
									A JPG, PNG or WebP under 4 MB. Replacing it keeps everything
									you placed.
								</p>
								{lowRes ? (
									<p className={styles.warn} role="status">
										This design is {lowRes} px, so it may print blurry. Export
										it at {CERT_SHARP_PX} px or wider.
									</p>
								) : null}
							</div>
						</div>
					) : null}

					<input
						ref={designFile}
						type="file"
						accept={ACCEPT}
						className={styles.srOnly}
						tabIndex={-1}
						aria-hidden="true"
						onChange={(e) => {
							const file = e.target.files?.[0];
							e.target.value = "";
							void uploadDesign(file);
						}}
					/>
					<input
						ref={pictureFile}
						type="file"
						accept={ACCEPT}
						className={styles.srOnly}
						tabIndex={-1}
						aria-hidden="true"
						onChange={(e) => {
							const file = e.target.files?.[0];
							e.target.value = "";
							void uploadPicture(file);
						}}
					/>
				</section>

				{image ? (
					<aside className={styles.side} aria-label="Layers and settings">
						<section className={styles.card} aria-labelledby={`${uid}layers`}>
							<div className={styles.cardHead}>
								<h4 className={styles.cardTitle} id={`${uid}layers`}>
									Layers
								</h4>
								<div className={styles.addRow}>
									<PickMenu
										className={`${styles.secondary} ${styles.add}`}
										disabled={full}
										chevron={!full}
										onPick={addText}
										groups={addGroups}
									>
										{full ? `${CERT_LAYERS_MAX} at most` : "Add text"}
									</PickMenu>
									<button
										type="button"
										className={`${styles.secondary} ${styles.add}`}
										disabled={
											full ||
											pictures >= CERT_PICTURES_MAX ||
											uploading?.kind === "picture"
										}
										aria-describedby={`${uid}pichelp`}
										onClick={() => {
											replacing.current = null;
											pictureFile.current?.click();
										}}
									>
										<ImageIcon />
										{uploading?.kind === "picture"
											? `${Math.round(uploading.share * 100)}%`
											: "Picture"}
									</button>
								</div>
							</div>
							{draft.layers.length > 0 ? (
								<ul className={styles.layers}>
									{draft.layers.map((layer) => (
										<li key={layer.id} className={styles.layerRow}>
											<button
												type="button"
												className={styles.layerButton}
												aria-current={layer.id === selectedId || undefined}
												onClick={() => setSelectedId(layer.id)}
											>
												<span className={styles.kind} aria-hidden="true">
													{KIND_TAG[layer.kind]}
												</span>
												{layerName(layer, questions)}
											</button>
											<button
												type="button"
												className={styles.remove}
												aria-label={`Remove ${layerName(layer, questions)}`}
												title="Remove"
												onClick={() => removeLayer(layer.id)}
											>
												<TrashIcon />
											</button>
										</li>
									))}
								</ul>
							) : (
								<p className={styles.note}>
									Nothing placed yet. Add the guest's name first.
								</p>
							)}
							{draft.layers.some((l) => l.kind === "qr") ? null : (
								<button
									type="button"
									className={styles.addCode}
									disabled={full}
									onClick={addCode}
								>
									<PlusIcon />
									Add a verify code
								</button>
							)}
							<p className={styles.note} id={`${uid}pichelp`}>
								Pictures are for signatures, logos and seals, up to{" "}
								{CERT_PICTURES_MAX}. A PNG with a transparent background blends
								in.
							</p>
						</section>

						{selected ? (
							<section
								className={styles.card}
								aria-labelledby={`${uid}settings`}
							>
								<h4 className={styles.cardTitle} id={`${uid}settings`}>
									{layerName(selected, questions)}
								</h4>
								<Inspector
									key={selected.id}
									layer={selected}
									questions={questions}
									addGroups={addGroups}
									guests={guests}
									sample={sample}
									fontsReady={fontsReady}
									solid={
										selected.kind === "picture" && solid.has(selected.path)
									}
									colours={[
										...new Set([
											INK,
											...draft.layers.flatMap((l) =>
												l.kind === "text" ? [l.colour] : [],
											),
										]),
									].slice(0, 6)}
									onReplace={() => {
										replacing.current = selected.id;
										pictureFile.current?.click();
									}}
									onChange={(patch) => updateLayer(selected.id, patch)}
								/>
							</section>
						) : (
							<p className={styles.status}>Select a layer to change it.</p>
						)}
					</aside>
				) : null}
			</div>

			{dirty || message.tone !== "plain" ? (
				<SaveBar
					className={styles.saveBar}
					message={message}
					dirty={dirty}
					pending={pending}
					onDiscard={() => {
						setDraft(saved);
						setUndo(null);
						setMessage({ tone: "plain", text: "" });
					}}
					onSave={() => startTransition(async () => void (await save()))}
				/>
			) : null}
		</div>
	);
}

/** The chosen layer's settings. Numbers apply on Enter or leaving the box. */
function Inspector({
	layer,
	questions,
	addGroups,
	guests,
	sample,
	fontsReady,
	solid,
	colours,
	onReplace,
	onChange,
}: {
	layer: CertLayer;
	questions: Question[];
	addGroups: { label: string; options: { value: string; label: string }[] }[];
	guests: PreviewGuest[];
	sample: CertValues;
	fontsReady: boolean;
	solid: boolean;
	colours: string[];
	onReplace: () => void;
	onChange: (patch: (l: CertLayer) => CertLayer) => void;
}) {
	const id = useId();
	const position = (
		<>
			<NumberBox
				label="X"
				value={layer.x}
				onCommit={(x) => onChange((l) => ({ ...l, x }))}
			/>
			<NumberBox
				label="Y"
				value={layer.y}
				onCommit={(y) => onChange((l) => ({ ...l, y }))}
			/>
		</>
	);

	if (layer.kind === "qr")
		return (
			<div className={styles.grid}>
				{position}
				<NumberBox
					label="Size"
					value={layer.size}
					min={CERT_QR_MIN}
					max={CERT_QR_MAX}
					onCommit={(size) =>
						onChange((l) =>
							l.kind === "qr"
								? {
										...l,
										size: Math.min(CERT_QR_MAX, Math.max(CERT_QR_MIN, size)),
									}
								: l,
						)
					}
				/>
				<p className={styles.note}>
					Opens this guest's certificate page, which shows it is real. Always
					dark on a light tile, so phones can scan it.
				</p>
			</div>
		);

	if (layer.kind === "picture")
		return (
			<div className={styles.grid}>
				{position}
				<NumberBox
					label="Width"
					value={layer.width}
					min={40}
					max={CERT_WIDTH - 2 * CERT_SAFE}
					onCommit={(width) =>
						onChange((l) => {
							if (l.kind !== "picture") return l;
							const w = Math.min(
								CERT_WIDTH - 2 * CERT_SAFE,
								Math.max(40, width),
							);
							return {
								...l,
								width: w,
								height: Math.max(8, Math.round((w * l.height) / l.width)),
							};
						})
					}
				/>
				<div className={styles.wide}>
					<button
						type="button"
						className={styles.secondary}
						onClick={onReplace}
					>
						Replace picture
					</button>
				</div>
				{solid ? (
					<p className={styles.warn} role="status">
						This picture has a solid background, so it shows as a box on your
						design. Use a PNG with a transparent background.
					</p>
				) : null}
			</div>
		);

	const text = (patch: Partial<CertTextLayer>) =>
		onChange((l) => (l.kind === "text" ? { ...l, ...patch } : l));

	return (
		<div className={styles.grid}>
			<div className={styles.wide}>
				<label className={styles.label} htmlFor={`${id}src`}>
					Shows
				</label>
				<select
					id={`${id}src`}
					className={styles.select}
					value={sourceKey(layer.source)}
					onChange={(e) =>
						text({ source: sourceFrom(e.target.value, layer.source) })
					}
				>
					{addGroups.map((g) => (
						<optgroup key={g.label} label={g.label}>
							{g.options.map((o) => (
								<option key={o.value} value={o.value}>
									{o.label}
								</option>
							))}
						</optgroup>
					))}
					{layer.source.type === "question" &&
					!questions.some(
						(q) =>
							layer.source.type === "question" && q.id === layer.source.fieldId,
					) ? (
						<option value={sourceKey(layer.source)}>A removed question</option>
					) : null}
				</select>
			</div>
			{layer.source.type === "own" ? (
				<div className={styles.wide}>
					<label className={styles.label} htmlFor={`${id}own`}>
						Words
					</label>
					<input
						id={`${id}own`}
						className={styles.input}
						value={layer.source.text}
						maxLength={CERT_OWN_TEXT_MAX}
						autoComplete="off"
						onChange={(e) =>
							text({ source: { type: "own", text: e.target.value } })
						}
						onBlur={(e) => {
							// Never left empty: an empty layer would print nothing.
							if (!e.target.value.trim())
								text({ source: { type: "own", text: "Your words" } });
						}}
					/>
				</div>
			) : null}
			{position}
			<NumberBox
				label="Width"
				value={layer.width}
				min={60}
				max={CERT_WIDTH - 2 * CERT_SAFE}
				onCommit={(width) =>
					text({
						width: Math.min(CERT_WIDTH - 2 * CERT_SAFE, Math.max(60, width)),
					})
				}
			/>
			<div className={styles.wide}>
				<label className={styles.label} htmlFor={`${id}font`}>
					Font
				</label>
				<select
					id={`${id}font`}
					className={styles.select}
					value={layer.font}
					onChange={(e) => text({ font: e.target.value as CertFont })}
				>
					{CERT_FONTS.map((f) => (
						<option key={f} value={f}>
							{CERT_FONT_NAMES[f]}
						</option>
					))}
				</select>
			</div>
			<NumberBox
				label="Size"
				value={layer.size}
				min={CERT_TEXT_MIN}
				max={CERT_TEXT_MAX}
				onCommit={(size) =>
					text({ size: Math.min(CERT_TEXT_MAX, Math.max(CERT_TEXT_MIN, size)) })
				}
			/>
			<div className={styles.span2}>
				<Segmented
					label="Weight"
					value={layer.bold ? "bold" : "regular"}
					options={[
						{ value: "regular" as const, label: "Regular" },
						{ value: "bold" as const, label: "Bold" },
					]}
					onChange={(w) => text({ bold: w === "bold" })}
				/>
			</div>
			<div className={styles.wide}>
				<Segmented
					label="Align"
					value={layer.align}
					options={[
						{ value: "left" as const, label: "Left" },
						{ value: "center" as const, label: "Centre" },
						{ value: "right" as const, label: "Right" },
					]}
					onChange={(align) => text({ align })}
				/>
			</div>
			<div className={styles.wide}>
				<Segmented
					label="Lines"
					value={String(layer.lines)}
					options={Array.from({ length: CERT_LINES_MAX }, (_, i) => ({
						value: String(i + 1),
						label: String(i + 1),
					}))}
					onChange={(n) => text({ lines: Number(n) })}
				/>
			</div>
			{fontsReady ? (
				<FitNote layer={layer} guests={guests} sample={sample} />
			) : null}
			<fieldset className={`${styles.segmentSet} ${styles.wide}`}>
				<legend className={styles.label}>Colour</legend>
				<div className={styles.colours}>
					{colours.map((c) => (
						<button
							key={c}
							type="button"
							className={styles.colourDot}
							style={{ background: c }}
							aria-label={c}
							aria-pressed={layer.colour === c}
							onClick={() => text({ colour: c })}
						/>
					))}
					<input
						type="color"
						className={styles.picker}
						value={layer.colour}
						aria-label="Any colour"
						onChange={(e) => text({ colour: e.target.value.toLowerCase() })}
					/>
					<HexBox
						value={layer.colour}
						onCommit={(colour) => text({ colour })}
					/>
				</div>
			</fieldset>
		</div>
	);
}

/**
 * Says how the longest value among the guests comes out: on one line,
 * smaller, wrapped, or not fitting at all, naming whose it is.
 */
function FitNote({
	layer,
	guests,
	sample,
}: {
	layer: CertTextLayer;
	guests: PreviewGuest[];
	sample: CertValues;
}) {
	const all = [
		...guests.map((g) => ({ who: g.name, values: g.values })),
		{ who: "", values: { ...sample, guest_name: LONGEST_NAME } },
	];
	let worst: {
		who: string;
		size: number;
		lines: number;
		over: boolean;
	} | null = null;
	for (const g of all) {
		const fitted = fitLayer(layer, certLayerText(layer, g.values));
		const row = {
			who: g.who,
			size: fitted.size,
			lines: fitted.lines.length,
			over: fitted.over,
		};
		if (
			!worst ||
			(row.over && !worst.over) ||
			(row.over === worst.over &&
				(row.size < worst.size ||
					(row.size === worst.size && row.lines > worst.lines)))
		)
			worst = row;
	}
	if (!worst) return null;
	const whose = worst.who
		? `${worst.who.split(" ")[0]}'s`
		: `a ${PERSON_NAME_MAX}-character name`;
	const text = worst.over
		? `${whose[0]?.toUpperCase()}${whose.slice(1)} doesn't fit. Make the box wider or allow another line.`
		: worst.size < layer.size || worst.lines > 1
			? `Long ones shrink to fit, then wrap. The longest, ${whose}, ${worst.lines > 1 ? `wraps onto ${worst.lines} lines at ${worst.size}` : `shows at ${worst.size}`}.`
			: `Everyone's fits on one line at ${layer.size}.`;
	return (
		<p className={styles.fit} data-over={worst.over || undefined} role="status">
			{text}
		</p>
	);
}

function HexBox({
	value,
	onCommit,
}: {
	value: string;
	onCommit: (value: string) => void;
}) {
	const [typed, setTyped] = useState<string | null>(null);
	const commit = () => {
		if (typed === null) return;
		const v = typed.trim().toLowerCase();
		const full = v.startsWith("#") ? v : `#${v}`;
		if (/^#[0-9a-f]{6}$/.test(full)) onCommit(full);
		setTyped(null);
	};
	return (
		<input
			className={`${styles.input} ${styles.hex}`}
			value={typed ?? value}
			maxLength={7}
			autoComplete="off"
			spellCheck={false}
			aria-label="Colour code, as #rrggbb"
			onChange={(e) => setTyped(e.target.value)}
			onBlur={commit}
			onKeyDown={(e) => {
				if (e.key === "Enter") {
					e.preventDefault();
					commit();
				}
			}}
		/>
	);
}

function NumberBox({
	label,
	value,
	min,
	max,
	onCommit,
}: {
	label: string;
	value: number;
	min?: number;
	max?: number;
	onCommit: (value: number) => void;
}) {
	const id = useId();
	const [typed, setTyped] = useState<string | null>(null);
	const commit = () => {
		if (typed === null) return;
		const n = Number.parseInt(typed, 10);
		if (Number.isFinite(n)) onCommit(n);
		setTyped(null);
	};
	return (
		<div>
			<label className={styles.label} htmlFor={id}>
				{label}
			</label>
			<input
				id={id}
				className={`${styles.input} ${styles.number}`}
				inputMode="numeric"
				autoComplete="off"
				value={typed ?? String(value)}
				aria-describedby={min !== undefined ? `${id}r` : undefined}
				onChange={(e) =>
					setTyped(e.target.value.replace(/[^\d]/g, "").slice(0, 4))
				}
				onBlur={commit}
				onKeyDown={(e) => {
					if (e.key === "Enter") {
						e.preventDefault();
						commit();
					}
				}}
			/>
			{min !== undefined && max !== undefined ? (
				<span className={styles.srOnly} id={`${id}r`}>
					From {min} to {max}
				</span>
			) : null}
		</div>
	);
}

/** A row of choices, one at a time: native radios, so arrow keys move. */
function Segmented<V extends string>({
	label,
	value,
	options,
	onChange,
}: {
	label: string;
	value: V;
	options: { value: V; label: string }[];
	onChange: (value: V) => void;
}) {
	const name = useId();
	return (
		<fieldset className={styles.segmentSet}>
			<legend className={styles.label}>{label}</legend>
			<div className={styles.segment}>
				{options.map((o) => (
					<label key={o.value} className={styles.segmentOption}>
						<input
							type="radio"
							name={name}
							className={styles.srOnly}
							checked={value === o.value}
							onChange={() => onChange(o.value)}
						/>
						{o.label}
					</label>
				))}
			</div>
		</fieldset>
	);
}
