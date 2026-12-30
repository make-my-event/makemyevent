"use client";

import { ChevronDownIcon } from "@/components/icons";
import { useId, useRef, useState } from "react";
import styles from "./pick-menu.module.css";

export type PickOption = {
	value: string;
	label: string;
	/**
	 * A tick box, not a choice: pressing it toggles it (onPick with its
	 * value) and the list stays open, so several can be ticked in one go.
	 */
	checked?: boolean;
	/** A quiet second line's worth on the right, such as a sample value. */
	hint?: string;
};
export type PickGroup = { label?: string; options: readonly PickOption[] };

/**
 * A button that opens a short list, for a choice that acts the moment it is
 * made: adding a layer, changing a member's role, sending a volunteer to a
 * door.
 *
 * Not a <select>. In Firefox, and in Chrome on Windows and Linux, an arrow
 * key on a closed select changes its value and fires change, so a select that
 * saves on change saves on a stray key press. Here nothing happens until a
 * choice is pressed.
 *
 * The list is a native popover, so it sits in the top layer: no card's
 * overflow and no open dialog can clip it, and the browser gives Escape,
 * a press outside, and focus back to the button for free. It is placed
 * under the button (over it when there is no room below) and closes when the
 * page scrolls, as a native select's list does.
 *
 * Keys: Down on the closed button opens it at the current choice (or the
 * first); Up and Down move, wrapping at the ends; Enter or Space picks.
 */
export function PickMenu({
	groups,
	value,
	onPick,
	children,
	srLabel,
	disabled,
	busy,
	chevron = true,
	className,
}: {
	groups: readonly PickGroup[];
	/** The current choice, ticked in the list. None for an action list. */
	value?: string | undefined;
	onPick: (value: string) => void;
	/** What the button shows. */
	children: React.ReactNode;
	/** Read before the button's text, as "Role of Asha:". */
	srLabel?: string | undefined;
	disabled?: boolean | undefined;
	/**
	 * Saving the last pick: the button stays focusable (a disabled button
	 * drops focus to the page) but does not open until it is done.
	 */
	busy?: boolean | undefined;
	chevron?: boolean;
	/** The button's look, in place of the secondary button. */
	className?: string | undefined;
}) {
	const panelId = useId();
	const [open, setOpen] = useState(false);
	const buttonRef = useRef<HTMLButtonElement>(null);
	const panelRef = useRef<HTMLDivElement>(null);

	function items() {
		return Array.from(
			panelRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? [],
		);
	}

	function place() {
		const button = buttonRef.current;
		const panel = panelRef.current;
		if (!button || !panel) return;
		const gap = 4;
		const edge = 8;
		const box = button.getBoundingClientRect();
		const width = panel.offsetWidth;
		const height = panel.offsetHeight;
		const below = window.innerHeight - box.bottom - gap - edge;
		const top =
			below >= height || box.top < height + gap + edge
				? box.bottom + gap
				: box.top - gap - height;
		// Held to the button's end edge, kept inside the window.
		const left = Math.min(
			Math.max(edge, box.right - width),
			window.innerWidth - width - edge,
		);
		panel.style.top = `${Math.round(top)}px`;
		panel.style.left = `${Math.round(left)}px`;
		panel.style.minWidth = `${Math.round(box.width)}px`;
	}

	function onToggle(event: React.SyntheticEvent<HTMLDivElement>) {
		const shown = (event.nativeEvent as ToggleEvent).newState === "open";
		setOpen(shown);
		if (!shown) return;
		place();
		// Scrolling moves the button out from under the list: close it, as a
		// native select does, rather than leave it floating.
		const close = (scroll: Event) => {
			if (panelRef.current?.contains(scroll.target as Node)) return;
			panelRef.current?.hidePopover();
		};
		const stop = () => {
			window.removeEventListener("scroll", close, true);
			window.removeEventListener("resize", hide);
			panelRef.current?.removeEventListener("toggle", ended);
		};
		const hide = () => panelRef.current?.hidePopover();
		const ended = (next: Event) => {
			if ((next as ToggleEvent).newState === "closed") stop();
		};
		window.addEventListener("scroll", close, true);
		window.addEventListener("resize", hide);
		panelRef.current?.addEventListener("toggle", ended);
	}

	function openAtCurrent() {
		const panel = panelRef.current;
		if (!panel) return;
		panel.showPopover();
		const list = items();
		(list.find((item) => item.dataset.value === value) ?? list[0])?.focus();
	}

	function onItemKey(event: React.KeyboardEvent) {
		if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
		event.preventDefault();
		const list = items();
		const at = list.indexOf(document.activeElement as HTMLButtonElement);
		const step = event.key === "ArrowDown" ? 1 : -1;
		list[(at + step + list.length) % list.length]?.focus();
	}

	function pick(next: string, box: boolean) {
		if (box) {
			onPick(next);
			return;
		}
		panelRef.current?.hidePopover();
		buttonRef.current?.focus();
		if (next !== value) onPick(next);
	}

	return (
		<>
			<button
				type="button"
				ref={buttonRef}
				className={`${className ?? styles.button} ${styles.trigger}`}
				popoverTarget={busy ? undefined : panelId}
				aria-expanded={open}
				aria-controls={panelId}
				disabled={disabled}
				aria-busy={busy || undefined}
				onKeyDown={(event) => {
					if (event.key === "ArrowDown" && !open && !busy) {
						event.preventDefault();
						openAtCurrent();
					}
				}}
			>
				{srLabel ? <span className={styles.srOnly}>{srLabel} </span> : null}
				<span className={styles.text}>{children}</span>
				{chevron ? <ChevronDownIcon className={styles.chevron} /> : null}
			</button>
			<div
				ref={panelRef}
				id={panelId}
				className={styles.panel}
				popover="auto"
				onToggle={onToggle}
			>
				{groups.map((group, index) =>
					group.label ? (
						<fieldset key={group.label} className={styles.group}>
							<legend className={styles.groupLabel}>{group.label}</legend>
							{group.options.map(renderItem)}
						</fieldset>
					) : (
						// biome-ignore lint/suspicious/noArrayIndexKey: unlabelled groups have no other name, and their order is fixed
						<div key={index}>{group.options.map(renderItem)}</div>
					),
				)}
			</div>
		</>
	);

	function renderItem(option: PickOption) {
		const box = option.checked !== undefined;
		const current = !box && option.value === value;
		return (
			<button
				key={option.value}
				type="button"
				className={styles.item}
				data-value={option.value}
				aria-current={current || undefined}
				aria-pressed={box ? option.checked : undefined}
				onClick={() => pick(option.value, box)}
				onKeyDown={onItemKey}
			>
				{box ? (
					<span className={styles.box} aria-hidden="true">
						{option.checked ? <Tick /> : null}
					</span>
				) : null}
				<span className={styles.itemText}>{option.label}</span>
				{option.hint ? (
					<span className={styles.hint}>{option.hint}</span>
				) : null}
				{current ? <Tick /> : null}
			</button>
		);
	}
}

function Tick() {
	return (
		<svg
			className={styles.tick}
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<path d="m20 6-11 11-5-5" />
		</svg>
	);
}
