"use client";

import dynamic from "next/dynamic";
import type EmailEditor from "./email-editor";
import styles from "./email-editor.module.css";

/** The editor's shape while it loads, at its size, so nothing moves. */
export function EmailEditorSkeleton() {
	return (
		<div className={styles.layout} aria-hidden="true">
			<span className={`${styles.bone} ${styles.boneMain}`} />
			<span className={`${styles.bone} ${styles.boneSide}`} />
		</div>
	);
}

/**
 * The email editor, loaded on demand: the rich-text editor in it is the
 * heaviest thing on the page.
 */
export const EmailEditorLoader = dynamic(() => import("./email-editor"), {
	ssr: false,
	loading: EmailEditorSkeleton,
}) as typeof EmailEditor;
