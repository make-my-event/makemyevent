"use client";

import { EVENT_TITLE_MAX } from "@makemyevent/core";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition } from "react";
import { EditIcon } from "@/components/icons";
import { renameEvent } from "./edit/actions";
import styles from "./event-header.module.css";

/**
 * The event's title in the header, renamed where it stands: pressing it
 * opens a box with the name selected. Enter or leaving the box saves,
 * Escape puts it back. The page address is not touched.
 */
export function EditableTitle({
	eventId,
	title,
}: {
	eventId: string;
	title: string;
}) {
	const id = useId();
	const router = useRouter();
	const [editing, setEditing] = useState(false);
	const [value, setValue] = useState(title);
	const [shown, setShown] = useState(title);
	const [error, setError] = useState<string | null>(null);
	const [pending, start] = useTransition();
	// Escape and Enter end editing before the blur that follows them.
	const done = useRef(false);
	const button = useRef<HTMLButtonElement>(null);

	function open() {
		done.current = false;
		setValue(shown);
		setError(null);
		setEditing(true);
	}

	function close() {
		done.current = true;
		setEditing(false);
		setError(null);
		// Focus back where it was, so the keyboard isn't left on the page.
		requestAnimationFrame(() => button.current?.focus());
	}

	function save() {
		const next = value.trim();
		if (next === shown) {
			close();
			return;
		}
		if (!next) {
			setError("Give the event a name.");
			return;
		}
		start(async () => {
			const result = await renameEvent(eventId, next);
			if (!result.ok) {
				setError(result.message);
				return;
			}
			setShown(result.title);
			close();
			router.refresh();
		});
	}

	if (!editing)
		return (
			<h1 className={styles.title}>
				<button
					ref={button}
					type="button"
					className={styles.titleButton}
					onClick={open}
				>
					<span className={styles.titleText}>{shown}</span>
					<span className={styles.srOnly}>, rename</span>
					<EditIcon className={styles.titleIcon} />
				</button>
			</h1>
		);

	return (
		<div className={styles.titleEdit}>
			<label className={styles.srOnly} htmlFor={id}>
				Event name
			</label>
			<input
				id={id}
				className={styles.titleInput}
				value={value}
				maxLength={EVENT_TITLE_MAX}
				// biome-ignore lint/a11y/noAutofocus: opened by pressing the title, so focus belongs here
				autoFocus
				onFocus={(event) => event.currentTarget.select()}
				aria-invalid={error ? true : undefined}
				aria-describedby={error ? `${id}e` : undefined}
				aria-busy={pending || undefined}
				readOnly={pending}
				onChange={(event) => {
					setValue(event.target.value);
					setError(null);
				}}
				onKeyDown={(event) => {
					if (event.key === "Enter") {
						event.preventDefault();
						save();
					} else if (event.key === "Escape") {
						event.preventDefault();
						close();
					}
				}}
				onBlur={() => {
					if (!done.current && !pending) save();
				}}
			/>
			{error ? (
				<p className={styles.titleError} id={`${id}e`} role="alert">
					{error}
				</p>
			) : null}
		</div>
	);
}
