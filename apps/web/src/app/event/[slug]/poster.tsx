"use client";

import { useId, useState } from "react";
import { CloseIcon } from "@/components/icons";
import { ownClose, useModalDialog } from "@/components/ui/use-modal-dialog";
import type { PosterShape } from "@/lib/poster-shape";
import styles from "./event-page.module.css";
import { IconButton } from "@/components/ui/icon-button";

/**
 * The poster on the ticket strip, small and whole: square or 4:5, as it
 * was made, never cropped to fit. Beside the details it is 200px wide; on a
 * phone it runs across the card, so a sharp screen may take the 1080-wide
 * copy. The frame has the poster's proportions before it loads, so nothing
 * moves when it arrives.
 *
 * Pressing it opens it full size in a dialog: Escape or Close shuts it, and
 * focus returns to the poster.
 */
export function Poster({
	small,
	large,
	shape,
	alt,
	title,
}: {
	small: string;
	large: string;
	shape: PosterShape;
	alt: string;
	title: string;
}) {
	const id = useId();
	const [open, setOpen] = useState(false);
	const ref = useModalDialog(open);
	const height = shape === "square" ? 1080 : 1350;

	return (
		<>
			<button
				type="button"
				className={styles.posterFrame}
				data-shape={shape}
				aria-haspopup="dialog"
				onClick={() => setOpen(true)}
			>
				{/* biome-ignore lint/performance/noImgElement: the organizer’s upload, pre-sized in storage */}
				<img
					className={styles.posterImage}
					src={large}
					srcSet={`${small} 540w, ${large} 1080w`}
					sizes="(min-width: 640px) 200px, calc(100vw - 2rem)"
					width={1080}
					height={height}
					alt={alt}
					fetchPriority="high"
					decoding="async"
				/>
				<span className={styles.srOnly}>, open the poster full size</span>
			</button>
			<dialog
				ref={ref}
				className={styles.posterDialog}
				aria-labelledby={`${id}title`}
				onClose={ownClose(() => setOpen(false))}
			>
				<div className={styles.dialogBar}>
					<h2 className={styles.dialogTitle} id={`${id}title`}>
						{title}
					</h2>
					<IconButton
						look="quiet"
						size="large"
						label="Close"
						tipAlign="end"
						tipSide="below"
						onClick={() => ref.current?.close()}
					>
						<CloseIcon />
					</IconButton>
				</div>
				{open ? (
					// biome-ignore lint/performance/noImgElement: the same upload, at full size
					<img
						className={styles.posterFull}
						src={large}
						alt={alt}
						width={1080}
						height={height}
					/>
				) : null}
			</dialog>
		</>
	);
}
