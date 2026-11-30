"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef, useState } from "react";
import styles from "./event-page.module.css";

/**
 * The venue on a map, for looking at, not setting: the pin can't move.
 *
 * MapLibre and its tiles are fetched only when the card is near the screen,
 * so they cost nothing to someone who never scrolls down. The box has its
 * height before then, so nothing moves when the map arrives.
 *
 * Cooperative gestures: on a phone one finger scrolls the page and two move
 * the map; with a mouse the wheel scrolls the page unless Ctrl (or ⌘) is
 * held. The map never traps someone reading down the page.
 *
 * Tiles from OpenFreeMap (OpenStreetMap data, free, no key); the light or
 * dark style follows the site's theme.
 */

const STYLES = {
	light: "https://tiles.openfreemap.org/styles/positron",
	dark: "https://tiles.openfreemap.org/styles/dark",
};

export function EventMap({
	lat,
	lng,
	label,
}: {
	lat: number;
	lng: number;
	/** The venue's name, for screen readers. */
	label: string;
}) {
	const boxRef = useRef<HTMLElement>(null);
	const [near, setNear] = useState(false);
	const [failed, setFailed] = useState(false);

	useEffect(() => {
		const box = boxRef.current;
		if (!box) return;
		const watch = new IntersectionObserver(
			(entries) => {
				if (entries.some((e) => e.isIntersecting)) {
					setNear(true);
					watch.disconnect();
				}
			},
			{ rootMargin: "300px" },
		);
		watch.observe(box);
		return () => watch.disconnect();
	}, []);

	useEffect(() => {
		if (!near) return;
		const box = boxRef.current;
		if (!box) return;
		let gone = false;
		let remove = () => {};
		(async () => {
			try {
				const maplibre = await import("maplibre-gl");
				maplibre.setWorkerUrl(
					new URL("maplibre-gl/dist/maplibre-gl-worker.mjs", import.meta.url)
						.href,
				);
				if (gone) return;
				const dark = document.documentElement.classList.contains("dark");
				const map = new maplibre.Map({
					container: box,
					style: dark ? STYLES.dark : STYLES.light,
					center: [lng, lat],
					zoom: 15,
					cooperativeGestures: true,
					attributionControl: { compact: true },
				});
				map.addControl(
					new maplibre.NavigationControl({ showCompass: false }),
					"top-right",
				);
				// The marker is drawn as SVG attributes, which can't read a
				// CSS variable: the theme's stamp colour, resolved.
				const stamp = getComputedStyle(document.documentElement)
					.getPropertyValue("--stamp")
					.trim();
				new maplibre.Marker(stamp ? { color: stamp } : {})
					.setLngLat([lng, lat])
					.addTo(map);
				map.on("error", () => {});
				remove = () => map.remove();
			} catch {
				if (!gone) setFailed(true);
			}
		})();
		return () => {
			gone = true;
			remove();
		};
	}, [near, lat, lng]);

	return (
		<div className={styles.mapBox}>
			{failed ? (
				<p className={styles.mapFailed}>
					The map couldn't load. Use Open in Maps below.
				</p>
			) : (
				<section
					ref={boxRef}
					className={styles.map}
					aria-label={`Map showing ${label}`}
				/>
			)}
		</div>
	);
}
