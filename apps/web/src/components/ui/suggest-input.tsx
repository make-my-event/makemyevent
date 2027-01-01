"use client";

import { ChevronDownIcon } from "@/components/icons";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import styles from "./suggest-input.module.css";

/**
 * A text field with suggestions to pick from, any other text allowed too:
 * a sponsor tier ("Gold"), a ticket category.
 *
 * In place of <datalist>. The browser's own list differs in each one (no
 * arrow in Firefox, an arrow in Chrome that opens nothing inside a modal
 * dialog, a list Safari only shows while typing), and it can't be styled.
 *
 * A combobox (WAI-ARIA APG, "editable combobox with list autocomplete"):
 * typing shows the suggestions that contain the text; the arrow button, or
 * Down, shows them all. Up and Down move, Enter picks the one the arrows are
 * on (with none on, Enter submits the form as typed), Escape closes the list
 * without closing the dialog around it.
 */
export function SuggestInput({
	id,
	value,
	onChange,
	suggestions,
	listLabel,
	className,
	...input
}: {
	id: string;
	value: string;
	onChange: (value: string) => void;
	suggestions: readonly string[];
	/** The list's name for screen readers, such as "Tier suggestions". */
	listLabel: string;
	/** The field's own look (the form's input class). */
	className?: string | undefined;
	placeholder?: string;
	maxLength?: number;
	required?: boolean;
	"aria-invalid"?: boolean | undefined;
	"aria-describedby"?: string | undefined;
}) {
	const own = useId();
	const listId = `${own}list`;
	const boxRef = useRef<HTMLDivElement>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	const listRef = useRef<HTMLDivElement>(null);
	const [open, setOpen] = useState(false);
	// All of them (from the arrow) or only those matching what's typed.
	const [all, setAll] = useState(false);
	const [active, setActive] = useState(-1);

	const options = useMemo(() => {
		const needle = value.trim().toLowerCase();
		if (all || needle === "") return suggestions;
		return suggestions.filter(
			(suggestion) =>
				suggestion.toLowerCase().includes(needle) &&
				suggestion.toLowerCase() !== needle,
		);
	}, [suggestions, value, all]);

	useEffect(() => {
		if (!open) return;
		const outside = (event: PointerEvent) => {
			if (!boxRef.current?.contains(event.target as Node)) setOpen(false);
		};
		document.addEventListener("pointerdown", outside);
		return () => document.removeEventListener("pointerdown", outside);
	}, [open]);

	// The one the arrows are on stays in sight.
	useEffect(() => {
		if (!open || active < 0) return;
		listRef.current?.children[active]?.scrollIntoView({ block: "nearest" });
	}, [open, active]);

	function show(everything: boolean) {
		setAll(everything);
		setActive(-1);
		setOpen(true);
	}

	function pick(suggestion: string) {
		onChange(suggestion);
		setOpen(false);
		inputRef.current?.focus();
	}

	const showing = open && options.length > 0;

	return (
		<div className={styles.box} ref={boxRef}>
			<input
				{...input}
				ref={inputRef}
				id={id}
				className={`${className ?? ""} ${suggestions.length > 0 ? styles.input : ""}`}
				role="combobox"
				aria-autocomplete="list"
				aria-expanded={showing}
				aria-controls={listId}
				aria-activedescendant={
					showing && active >= 0 ? `${own}opt${active}` : undefined
				}
				autoComplete="off"
				value={value}
				onChange={(event) => {
					onChange(event.target.value);
					show(false);
				}}
				onBlur={(event) => {
					if (!boxRef.current?.contains(event.relatedTarget as Node))
						setOpen(false);
				}}
				onKeyDown={(event) => {
					if (event.key === "ArrowDown" || event.key === "ArrowUp") {
						event.preventDefault();
						if (!showing) {
							show(true);
							return;
						}
						const step = event.key === "ArrowDown" ? 1 : -1;
						setActive((current) =>
							current < 0
								? step > 0
									? 0
									: options.length - 1
								: (current + step + options.length) % options.length,
						);
					} else if (event.key === "Enter" && showing && active >= 0) {
						event.preventDefault();
						const suggestion = options[active];
						if (suggestion) pick(suggestion);
					} else if (event.key === "Escape" && showing) {
						// Closes the list, not the dialog the field is in.
						event.preventDefault();
						event.stopPropagation();
						setOpen(false);
					}
				}}
			/>
			{/* No arrow when there is nothing to show: it would open nothing. */}
			{suggestions.length > 0 ? (
				<button
					type="button"
					className={styles.toggle}
					tabIndex={-1}
					aria-label={showing ? "Hide suggestions" : "Show suggestions"}
					aria-controls={listId}
					aria-expanded={showing}
					onPointerDown={(event) => event.preventDefault()}
					onClick={() => {
						if (showing) setOpen(false);
						else show(true);
						inputRef.current?.focus();
					}}
				>
					<ChevronDownIcon className={styles.chevron} />
				</button>
			) : null}
			<div
				ref={listRef}
				id={listId}
				role="listbox"
				aria-label={listLabel}
				className={styles.list}
				hidden={!showing}
			>
				{showing
					? options.map((suggestion, index) => (
							// biome-ignore lint/a11y/useKeyWithClickEvents: keys are handled on the combobox input, as the pattern requires
							<div
								key={suggestion}
								id={`${own}opt${index}`}
								role="option"
								tabIndex={-1}
								aria-selected={index === active}
								className={styles.option}
								onPointerDown={(event) => event.preventDefault()}
								onPointerMove={() => setActive(index)}
								onClick={() => pick(suggestion)}
							>
								{suggestion}
							</div>
						))
					: null}
			</div>
		</div>
	);
}
