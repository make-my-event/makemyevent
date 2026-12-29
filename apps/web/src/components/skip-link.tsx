"use client";

import styles from "./skip-link.module.css";

/**
 * The first stop for the Tab key on every page: it moves focus past the header
 * to the page's own <main>. Pages don't all give <main> an id, so with script
 * it finds the element itself; without script it falls back to #main.
 */
export function SkipLink() {
	return (
		// biome-ignore lint/a11y/useValidAnchor: a real in-page link (#main) that also works without script; the click only finds <main> when it has no id
		<a
			className={styles.skipLink}
			href="#main"
			onClick={(event) => {
				const main =
					document.getElementById("main") ?? document.querySelector("main");
				if (!main) return;
				event.preventDefault();
				if (!main.hasAttribute("tabindex")) main.setAttribute("tabindex", "-1");
				main.focus();
			}}
		>
			Skip to content
		</a>
	);
}
