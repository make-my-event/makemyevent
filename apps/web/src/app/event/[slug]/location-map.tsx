"use client";

import dynamic from "next/dynamic";
import styles from "./event-page.module.css";

/**
 * The map's code and styles, fetched after the page is up: the box is
 * drawn at once, at its final height, and MapLibre itself only once the
 * card is near the screen (event-map.tsx).
 */
export const LocationMap = dynamic(
	() => import("./event-map").then((m) => m.EventMap),
	{ ssr: false, loading: () => <div className={styles.mapBox} /> },
);
