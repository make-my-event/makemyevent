"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import styles from "./ui/ui.module.css";

const count = new Intl.NumberFormat("en-US");
const DURATION = 600;
const noSubscribe = () => () => {};

/**
 * A count that rolls to its value instead of appearing: up from zero when it
 * first shows after a move within the dashboard, and from the old value to
 * the new whenever it changes (guests checked in, say).
 *
 * On a full page load the server has already painted the number, so it
 * stays put: rolling from zero there would flash the real number, then 0.
 * A change mid-roll starts the next roll from wherever this one had got
 * to, so it never jumps. Under prefers-reduced-motion it simply changes.
 *
 * The rolling digits are hidden from screen readers, which read the final
 * value once. The box is held at the final value's width, so the text
 * after it does not shuffle while the digits run.
 */
export function CountUp({
	value,
	className,
}: {
	value: number;
	className?: string | undefined;
}) {
	// True only while hydrating server HTML.
	const hydrating = useSyncExternalStore(
		noSubscribe,
		() => false,
		() => true,
	);
	const [shown, setShown] = useState(() => (hydrating ? value : 0));
	const at = useRef(shown);

	useEffect(() => {
		const from = at.current;
		if (from === value) return;
		if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
			at.current = value;
			setShown(value);
			return;
		}
		const start = performance.now();
		let frame = 0;
		const step = (now: number) => {
			const t = Math.min(1, (now - start) / DURATION);
			// Ease out: quick at first, settling onto the number.
			const next = Math.round(from + (value - from) * (1 - (1 - t) ** 3));
			at.current = next;
			setShown(next);
			if (t < 1) frame = requestAnimationFrame(step);
		};
		frame = requestAnimationFrame(step);
		return () => cancelAnimationFrame(frame);
	}, [value]);

	const final = count.format(value);
	return (
		<span className={className}>
			<span
				className={styles.countUp}
				style={{ minInlineSize: `${final.length}ch` }}
				aria-hidden="true"
			>
				{count.format(shown)}
			</span>
			<span className={styles.srOnly}>{final}</span>
		</span>
	);
}
