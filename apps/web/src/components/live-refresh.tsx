"use client";

import { useRouter } from "next/navigation";
import { startTransition, useEffect, useRef } from "react";

/**
 * Keeps a page current while it is open: every `every` milliseconds it asks
 * the server for the page again, quietly, so new registrations, check-ins
 * and changes made by others appear without a reload. What is on screen
 * stays until the new page is ready: no skeleton, no jump in scroll, and
 * React keeps what was typed and selected.
 *
 * It waits while nobody would see it or it could get in the way: the tab
 * hidden, no connection, a dialog open, or someone typing in a field. When
 * the tab comes back into view after longer than `every`, it refreshes at
 * once.
 */
export function LiveRefresh({ every = 30_000 }: { every?: number }) {
	const router = useRouter();
	const last = useRef(Date.now());

	useEffect(() => {
		const busy = () => {
			if (document.visibilityState !== "visible" || !navigator.onLine)
				return true;
			if (document.querySelector("dialog[open]")) return true;
			const active = document.activeElement;
			return (
				active instanceof HTMLElement &&
				active.matches("input, textarea, select, [contenteditable]")
			);
		};
		const refresh = () => {
			if (busy()) return;
			last.current = Date.now();
			startTransition(() => router.refresh());
		};
		const timer = window.setInterval(refresh, every);
		const onShow = () => {
			if (
				document.visibilityState === "visible" &&
				Date.now() - last.current >= every
			)
				refresh();
		};
		document.addEventListener("visibilitychange", onShow);
		return () => {
			window.clearInterval(timer);
			document.removeEventListener("visibilitychange", onShow);
		};
	}, [router, every]);

	return null;
}
