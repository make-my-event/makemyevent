"use client";

import { useSyncExternalStore } from "react";

function subscribe(change: () => void) {
	window.addEventListener("online", change);
	window.addEventListener("offline", change);
	return () => {
		window.removeEventListener("online", change);
		window.removeEventListener("offline", change);
	};
}

/**
 * Whether the browser has a connection, kept current. The server, and the
 * first render, assume it does, so nothing warns before it knows.
 */
export function useOnline(): boolean {
	return useSyncExternalStore(
		subscribe,
		() => navigator.onLine,
		() => true,
	);
}
