"use client";

import { useEffect, useState } from "react";
import styles from "./event-page.module.css";

/**
 * Phones: a Register button held at the foot of the screen while the form
 * is out of sight, as MakeMyPass keeps one. It is a link to the form, so it
 * works without script too (it simply never appears then). Once any of the
 * form is on screen it goes, so it never covers the form it points at.
 *
 * Shown only while registration is open and a ticket can be had: the page
 * decides that and leaves this out otherwise.
 */
export function RegisterJump({ targetId }: { targetId: string }) {
	const [show, setShow] = useState(false);

	useEffect(() => {
		const form = document.getElementById(targetId);
		if (!form) return;
		const watch = new IntersectionObserver(([entry]) => {
			setShow(entry ? !entry.isIntersecting : false);
		});
		watch.observe(form);
		return () => watch.disconnect();
	}, [targetId]);

	if (!show) return null;
	return (
		<div className={styles.jump}>
			<a
				className={`${styles.primary} ${styles.jumpButton}`}
				href={`#${targetId}`}
			>
				Register
			</a>
		</div>
	);
}
