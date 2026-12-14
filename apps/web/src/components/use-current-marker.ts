"use client";

import { type RefObject, useLayoutEffect } from "react";

/**
 * Slides one marker to the chosen item of a row or list of links, instead
 * of the highlight vanishing from one item and appearing on the next.
 *
 * It measures the item marked `aria-current="page"` inside `ref` and writes
 * its box to the container as --marker-x, --marker-y, --marker-w and
 * --marker-h, relative to the container's padding box, so an absolutely
 * placed marker inside it can sit there. Scrolling rows are measured in
 * their scrolled coordinates, so the marker scrolls with the items.
 *
 * The container's data-marker says where it stands, for the stylesheet:
 * - absent: not measured yet (server render, or no item chosen). The chosen
 *   item keeps its own highlight, so the first paint is already right.
 * - "placed": measured, marker in place but not moving yet, so it does not
 *   fly in from a corner on load.
 * - "live": from the next frame on, the marker transitions between items.
 *
 * `chosen` is whatever names the chosen item, so a change re-measures.
 */
export function useCurrentMarker(
	ref: RefObject<HTMLElement | null>,
	chosen: unknown,
) {
	// biome-ignore lint/correctness/useExhaustiveDependencies: re-measures on purpose whenever the chosen item changes
	useLayoutEffect(() => {
		const box = ref.current;
		if (!box) return;

		const place = () => {
			const item = box.querySelector<HTMLElement>('[aria-current="page"]');
			if (!item || item.offsetParent === null) {
				delete box.dataset.marker;
				return;
			}
			const outer = box.getBoundingClientRect();
			const inner = item.getBoundingClientRect();
			const x = inner.left - outer.left - box.clientLeft + box.scrollLeft;
			const y = inner.top - outer.top - box.clientTop + box.scrollTop;
			box.style.setProperty("--marker-x", `${x}px`);
			box.style.setProperty("--marker-y", `${y}px`);
			box.style.setProperty("--marker-w", `${inner.width}px`);
			box.style.setProperty("--marker-h", `${inner.height}px`);
			if (!box.dataset.marker) box.dataset.marker = "placed";
		};

		place();
		const frame = requestAnimationFrame(() => {
			if (box.dataset.marker) box.dataset.marker = "live";
		});
		// A container that changes size (the sidebar expanding, the window
		// narrowing to the phone strip) moves its items; follow them.
		const watch = new ResizeObserver(place);
		watch.observe(box);
		return () => {
			cancelAnimationFrame(frame);
			watch.disconnect();
		};
	}, [chosen]);
}
