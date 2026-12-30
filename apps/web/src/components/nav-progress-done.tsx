"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect } from "react";

/**
 * Ends the top bar a link press started (lib/nav-progress-script.mjs) once
 * the new page has been drawn: the address has changed.
 */
export function NavProgressDone() {
	const pathname = usePathname();
	const search = useSearchParams().toString();
	useEffect(() => {
		void pathname;
		void search;
		document.documentElement.removeAttribute("data-navigating");
	}, [pathname, search]);
	return null;
}
