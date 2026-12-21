"use client";

import { type RefObject, useLayoutEffect, useRef } from "react";

/**
 * Slides items to their new places when a list changes (a filter applied,
 * a search narrowed) instead of letting them jump. Each item carries
 * `data-flip="<its id>"`; `version` is whatever changes with the list.
 *
 * FLIP: after React has put the items in their new places, each one that
 * moved is put back where it was with a translate and no transition, then
 * on the next frame let go, so its stylesheet's `translate` transition
 * carries it home. Items new to the list arrive by their own
 * @starting-style; items gone from it simply leave.
 *
 * Places are offsets within the list, not the screen, so a scroll between
 * two versions moves nothing. Under prefers-reduced-motion nothing slides.
 */
export function useFlip(ref: RefObject<HTMLElement | null>, version: unknown) {
	const last = useRef(new Map<string, number>());

	// biome-ignore lint/correctness/useExhaustiveDependencies: measures on purpose only when the list changes
	useLayoutEffect(() => {
		const box = ref.current;
		if (!box) return;
		const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		const next = new Map<string, number>();
		const moved: HTMLElement[] = [];
		for (const item of box.querySelectorAll<HTMLElement>("[data-flip]")) {
			const id = item.dataset.flip ?? "";
			const top = item.offsetTop;
			next.set(id, top);
			const before = last.current.get(id);
			if (still || before === undefined || before === top) continue;
			item.style.transition = "none";
			item.style.translate = `0 ${before - top}px`;
			moved.push(item);
		}
		last.current = next;
		if (moved.length === 0) return;
		// Commit the start position before letting go.
		void box.offsetHeight;
		const frame = requestAnimationFrame(() => {
			for (const item of moved) {
				item.style.transition = "";
				item.style.translate = "";
			}
		});
		return () => {
			cancelAnimationFrame(frame);
			for (const item of moved) {
				item.style.transition = "";
				item.style.translate = "";
			}
		};
	}, [version]);
}
