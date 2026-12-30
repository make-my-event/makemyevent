"use client";

import { FORM_LIMITS, type FormField } from "@makemyevent/core";
import { useEffect, useRef, useState } from "react";
import { CloseIcon, TickIcon, UploadIcon } from "@/components/icons";
import { IconButton } from "@/components/ui/icon-button";
import { ProgressBar } from "@/components/ui/progress-bar";
import { putWithProgress } from "@/lib/upload-progress";
import styles from "./file-question.module.css";

/**
 * A file question as a guest answers it: choose or drop one file, watch it
 * go, then see it with Replace and Remove. The answer is the upload's id,
 * set only once the server has checked the stored file (app/api/form-files).
 *
 *   ┌───────────────────────────────────────────────┐
 *   │  ⤒  Choose a file  or drop it here              │
 *   │     PDF or image, up to 5 MB                    │
 *   └───────────────────────────────────────────────┘
 *   ┌───────────────────────────────────────────────┐
 *   │  ✓  my-cv.pdf · 1.2 MB          Replace   ✕     │
 *   └───────────────────────────────────────────────┘
 */

type Phase =
	| { at: "idle" }
	| { at: "sending"; name: string; share: number }
	| { at: "checking"; name: string };

/** What the browser knows of an upload it made, for when the field remounts. */
const known = new Map<string, { name: string; bytes: number }>();

/**
 * Files sent before (applying again, Edit submission), so a file answer
 * shows its name rather than "File added".
 */
export function rememberFiles(
	files: readonly { id: string; name: string; bytes: number }[],
): void {
	for (const file of files)
		known.set(file.id, { name: file.name, bytes: file.bytes });
}

const MIME: Record<"pdf" | "image", string[]> = {
	pdf: ["application/pdf"],
	image: ["image/jpeg", "image/png", "image/webp"],
};

function sizeText(bytes: number): string {
	if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
	return `${(bytes / 1048576).toFixed(1)} MB`;
}

export function acceptText(accept: readonly string[]): string {
	const pdf = accept.includes("pdf");
	const image = accept.includes("image");
	if (pdf && image) return "PDF or image";
	if (pdf) return "PDF";
	return "JPG, PNG or WebP image";
}

async function post(
	url: string,
	body: unknown,
): Promise<{ ok: boolean; json: Record<string, unknown> }> {
	const response = await fetch(url, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});
	let json: Record<string, unknown> = {};
	try {
		json = (await response.json()) as Record<string, unknown>;
	} catch {
		// Not JSON: the fallback message stands.
	}
	return { ok: response.ok, json };
}

const LOST =
	"The upload didn’t finish. Check your connection and choose the file again.";

export function FileQuestion({
	id,
	field,
	eventId,
	answer,
	describedBy,
	invalid,
	onAnswer,
}: {
	id: string;
	field: FormField;
	eventId: string;
	/** The upload's id once it is checked; null before. */
	answer: string | null;
	describedBy: string | undefined;
	invalid: boolean;
	onAnswer: (value: string | null) => void;
}) {
	const accept = field.settings.accept ?? [];
	const limitMb = field.settings.maxSizeMb ?? FORM_LIMITS.fileMb;
	const [phase, setPhase] = useState<Phase>({ at: "idle" });
	const [error, setError] = useState<string | null>(null);
	const [dragging, setDragging] = useState(false);
	const input = useRef<HTMLInputElement>(null);
	const abort = useRef<AbortController | null>(null);
	const errorId = `${id}upload`;
	const file = answer ? known.get(answer) : undefined;

	// Leaving the page mid-upload stops it.
	useEffect(() => () => abort.current?.abort(), []);

	async function send(chosen: File) {
		setError(null);
		const allowed = accept.flatMap((t) => MIME[t as "pdf" | "image"] ?? []);
		if (!allowed.includes(chosen.type)) {
			setError(
				accept.includes("pdf") && accept.includes("image")
					? "Use a PDF, or a JPG, PNG or WebP image."
					: accept.includes("pdf")
						? "Use a PDF."
						: "Use a JPG, PNG or WebP image.",
			);
			return;
		}
		if (chosen.size === 0) {
			setError("That file is empty.");
			return;
		}
		if (chosen.size > limitMb * 1048576) {
			setError(
				`That file is ${sizeText(chosen.size)}. The limit is ${limitMb} MB.`,
			);
			return;
		}
		abort.current?.abort();
		const controller = new AbortController();
		abort.current = controller;
		setPhase({ at: "sending", name: chosen.name, share: 0 });
		try {
			const started = await post("/api/form-files", {
				event: eventId,
				field: field.id,
				name: chosen.name,
				mime: chosen.type,
				bytes: chosen.size,
			});
			const upload = started.json.upload;
			const url = started.json.url;
			if (!started.ok || typeof upload !== "string" || typeof url !== "string")
				throw new Error(
					typeof started.json.error === "string" ? started.json.error : LOST,
				);
			const stored = await putWithProgress(
				url,
				chosen,
				(share) => setPhase({ at: "sending", name: chosen.name, share }),
				controller.signal,
			);
			if (!stored) throw new Error(LOST);
			setPhase({ at: "checking", name: chosen.name });
			const checked = await post("/api/form-files/check", {
				event: eventId,
				upload,
			});
			if (!checked.ok)
				throw new Error(
					typeof checked.json.error === "string" ? checked.json.error : LOST,
				);
			const bytes =
				typeof checked.json.bytes === "number"
					? checked.json.bytes
					: chosen.size;
			known.set(upload, { name: chosen.name, bytes });
			setPhase({ at: "idle" });
			onAnswer(upload);
		} catch (caught) {
			if (controller.signal.aborted) return;
			setPhase({ at: "idle" });
			setError(
				caught instanceof Error && caught.message !== "upload failed"
					? caught.message
					: LOST,
			);
		} finally {
			if (input.current) input.current.value = "";
		}
	}

	const picker = (
		<input
			ref={input}
			id={id}
			className={styles.input}
			type="file"
			accept={accept.flatMap((t) => MIME[t as "pdf" | "image"] ?? []).join(",")}
			aria-describedby={
				[describedBy, error ? errorId : ""].filter(Boolean).join(" ") ||
				undefined
			}
			aria-invalid={invalid || error ? true : undefined}
			onChange={(event) => {
				const chosen = event.target.files?.[0];
				if (chosen) void send(chosen);
			}}
		/>
	);

	const busy = phase.at !== "idle";
	return (
		<div className={styles.wrap}>
			{busy ? (
				<div className={styles.row}>
					<div className={styles.rowText}>
						<span className={styles.name}>{phase.name}</span>
						<span className={styles.status} role="status">
							{phase.at === "sending"
								? `Uploading… ${Math.round(phase.share * 100)}%`
								: "Checking the file…"}
						</span>
						<ProgressBar share={phase.at === "sending" ? phase.share : 1} />
					</div>
					<IconButton
						label="Stop uploading"
						tip="Stop"
						look="quiet"
						onClick={() => {
							abort.current?.abort();
							setPhase({ at: "idle" });
						}}
					>
						<CloseIcon />
					</IconButton>
				</div>
			) : answer ? (
				<div className={styles.row}>
					<TickIcon className={styles.done} />
					<div className={styles.rowText}>
						<span className={styles.name}>{file?.name ?? "File added"}</span>
						{file ? (
							<span className={styles.status}>{sizeText(file.bytes)}</span>
						) : null}
					</div>
					<label className={styles.replace} htmlFor={id}>
						Replace
						{picker}
					</label>
					<IconButton
						label={`Remove ${file?.name ?? "the file"}`}
						tip="Remove"
						look="quiet"
						onClick={() => {
							setError(null);
							onAnswer(null);
						}}
					>
						<CloseIcon />
					</IconButton>
				</div>
			) : (
				<label
					htmlFor={id}
					className={styles.drop}
					data-dragging={dragging || undefined}
					data-invalid={invalid || error ? true : undefined}
					onDragOver={(event) => {
						event.preventDefault();
						setDragging(true);
					}}
					onDragLeave={() => setDragging(false)}
					onDrop={(event) => {
						event.preventDefault();
						setDragging(false);
						const chosen = event.dataTransfer.files[0];
						if (chosen) void send(chosen);
					}}
				>
					<UploadIcon className={styles.icon} />
					<span className={styles.dropText}>
						<span className={styles.choose}>Choose a file</span>
						<span className={styles.or}>or drop it here</span>
						<span className={styles.hint}>
							{acceptText(accept)}, up to {limitMb} MB
						</span>
					</span>
					{picker}
				</label>
			)}
			{error ? (
				<p className={styles.error} id={errorId} role="alert">
					{error}
				</p>
			) : null}
		</div>
	);
}
