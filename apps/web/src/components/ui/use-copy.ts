"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Puts text on the clipboard. False when the browser refused: the caller
 * says so, and the text is still there to select by hand.
 */
export async function copyText(text: string): Promise<boolean> {
	try {
		await navigator.clipboard.writeText(text);
		return true;
	} catch {
		return false;
	}
}

/**
 * Copies text and remembers, for two seconds, that it did. `copied` is
 * whether anything was; `copiedKey` which item, for a panel that copies
 * several things (`copy(text, key)`). A refused copy changes nothing on
 * screen. Resolves to whether it worked.
 */
export function useCopy() {
	const [copiedKey, setCopiedKey] = useState<string | null>(null);
	const timer = useRef<number | undefined>(undefined);

	useEffect(() => () => window.clearTimeout(timer.current), []);

	const copy = useCallback(async (text: string, key = "copied") => {
		if (!(await copyText(text))) return false;
		setCopiedKey(key);
		window.clearTimeout(timer.current);
		timer.current = window.setTimeout(() => setCopiedKey(null), 2000);
		return true;
	}, []);

	return { copied: copiedKey !== null, copiedKey, copy };
}
