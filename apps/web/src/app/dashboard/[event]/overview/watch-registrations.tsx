"use client";

import { useRouter } from "next/navigation";
import { startTransition, useEffect, useRef } from "react";
import { newestRegistration } from "./live-actions";

/** How often the Overview asks whether anyone new has registered. */
const EVERY_MS = 5_000;

/**
 * Asks every few seconds for the newest registration's id, and refreshes
 * the page the moment it changes, so a new guest's name, the counts and the
 * bar arrive within seconds. The ask is one indexed row; the page itself is
 * only fetched when something changed. Waits while the tab is hidden or
 * offline, and asks at once when it comes back.
 */
export function WatchRegistrations({
	eventId,
	newestId,
}: {
	eventId: string;
	newestId: string | null;
}) {
	const router = useRouter();
	const known = useRef(newestId);
	known.current = newestId;

	useEffect(() => {
		let asking = false;
		const ask = async () => {
			if (asking) return;
			if (document.visibilityState !== "visible" || !navigator.onLine) return;
			asking = true;
			try {
				const newest = await newestRegistration(eventId);
				if (newest !== null && newest !== known.current) {
					known.current = newest;
					startTransition(() => router.refresh());
				}
			} catch {
				// Offline or a deploy in between: the next ask tries again.
			} finally {
				asking = false;
			}
		};
		const timer = window.setInterval(() => void ask(), EVERY_MS);
		const onShow = () => {
			if (document.visibilityState === "visible") void ask();
		};
		document.addEventListener("visibilitychange", onShow);
		return () => {
			window.clearInterval(timer);
			document.removeEventListener("visibilitychange", onShow);
		};
	}, [eventId, router]);

	return null;
}
