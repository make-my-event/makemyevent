"use client";

import { useId, useState } from "react";
import styles from "./event-page.module.css";

/**
 * A long About, folded to its first lines on a main event's page so the
 * events below it are reached without a long scroll. The page decides on
 * the server whether it is long, so the Read more row is there from the
 * first paint and nothing moves when the script arrives.
 */
export function AboutFold({ children }: { children: React.ReactNode }) {
	const id = useId();
	const [open, setOpen] = useState(false);
	return (
		<>
			<div
				className={styles.fold}
				id={`${id}text`}
				data-open={open ? "" : undefined}
			>
				{children}
			</div>
			<button
				type="button"
				className={styles.foldButton}
				aria-expanded={open}
				aria-controls={`${id}text`}
				onClick={() => setOpen((was) => !was)}
			>
				{open ? "Show less" : "Read more"}
				<span className={styles.foldChevron} aria-hidden="true" />
			</button>
		</>
	);
}
