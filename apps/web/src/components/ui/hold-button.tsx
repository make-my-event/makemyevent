"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import styles from "./ui.module.css";

/** As --duration-hold in globals.css. */
const HOLD_MS = 1200;
const REDUCE = "(prefers-reduced-motion: reduce)";

function subscribeReduce(onChange: () => void) {
	const query = window.matchMedia(REDUCE);
	query.addEventListener("change", onChange);
	return () => query.removeEventListener("change", onChange);
}

/**
 * The last step of something that can't be undone, as a press held until a
 * line has filled the button, so a slip or a stray tap does nothing. It
 * comes after a plain question, never instead of one.
 *
 * - Pointer: press and hold; letting go early lets the line run back.
 * - Keyboard: hold Space or Enter the same way.
 * - Assistive technology that activates a button without a press (a
 *   screen reader's "click") confirms at once: that person has already
 *   read and answered the question before it.
 * - prefers-reduced-motion: a plain button, since the moving line is the
 *   only sign of how long is left.
 */
export function HoldButton({
	onConfirm,
	className,
	disabled = false,
	busy = false,
	children,
}: {
	onConfirm: () => void;
	className?: string | undefined;
	disabled?: boolean;
	busy?: boolean;
	children: React.ReactNode;
}) {
	const [holding, setHolding] = useState(false);
	const timer = useRef<number | undefined>(undefined);
	// A press began here, so the click that follows it is not an AT click.
	const pressed = useRef(false);
	const still = useSyncExternalStore(
		subscribeReduce,
		() => window.matchMedia(REDUCE).matches,
		() => false,
	);

	useEffect(() => () => window.clearTimeout(timer.current), []);

	function begin() {
		if (disabled || holding) return;
		pressed.current = true;
		setHolding(true);
		window.clearTimeout(timer.current);
		timer.current = window.setTimeout(() => {
			setHolding(false);
			onConfirm();
		}, HOLD_MS);
	}

	function end() {
		window.clearTimeout(timer.current);
		setHolding(false);
	}

	if (still)
		return (
			<button
				type="button"
				className={className}
				disabled={disabled}
				aria-busy={busy || undefined}
				onClick={onConfirm}
			>
				{children}
			</button>
		);

	return (
		<button
			type="button"
			className={className ? `${styles.hold} ${className}` : styles.hold}
			data-holding={holding || undefined}
			disabled={disabled}
			aria-busy={busy || undefined}
			onPointerDown={(event) => {
				if (event.button !== 0) return;
				event.currentTarget.setPointerCapture(event.pointerId);
				begin();
			}}
			onPointerUp={end}
			onPointerCancel={end}
			onLostPointerCapture={end}
			onKeyDown={(event) => {
				if (event.key !== " " && event.key !== "Enter") return;
				// No click from the key: holding it is the confirmation.
				event.preventDefault();
				if (!event.repeat) begin();
			}}
			onKeyUp={(event) => {
				if (event.key !== " " && event.key !== "Enter") return;
				event.preventDefault();
				end();
				// Keys bring no click, so nothing is left to skip.
				pressed.current = false;
			}}
			onBlur={end}
			// A long press on a phone would otherwise open the text menu.
			onContextMenu={(event) => event.preventDefault()}
			onClick={() => {
				if (pressed.current) {
					pressed.current = false;
					return;
				}
				if (!disabled) onConfirm();
			}}
		>
			<span className={styles.holdFill} aria-hidden="true" />
			{children}
		</button>
	);
}
