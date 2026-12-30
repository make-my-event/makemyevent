"use client";

import { useId, useRef } from "react";
import { RightIcon } from "@/components/icons";
import { initials, monogram } from "@/lib/initials";
import styles from "./hosted-by.module.css";

export type HostedByEntry = {
	name: string;
	role: "host" | "cohost" | "admin";
	/** An organization's page; null for a person. */
	handle: string | null;
	/** The logo's address, already made. */
	logo: string | null;
};

const ROLE_LABEL = { host: "Host", cohost: "Co-host", admin: "Admin" } as const;
/** As many marks as sit side by side before the rest is only named. */
const MARKS = 3;

/** "A", "A and B", "A, B and C", "A, B and 2 others". */
export function hostLine(names: string[]): string {
	if (names.length <= 1) return names[0] ?? "";
	if (names.length === 2) return `${names[0]} and ${names[1]}`;
	if (names.length === 3) return `${names[0]}, ${names[1]} and ${names[2]}`;
	return `${names[0]}, ${names[1]} and ${names.length - 2} others`;
}

function Mark({ entry }: { entry: HostedByEntry }) {
	return (
		<span className={styles.mark} aria-hidden="true">
			{entry.logo ? (
				// biome-ignore lint/performance/noImgElement: a stored logo, already sized to 256px by the server
				<img src={entry.logo} alt="" width={24} height={24} />
			) : entry.handle ? (
				monogram(entry.name)
			) : (
				initials(entry.name)
			)}
		</span>
	);
}

/**
 * Hosted by, under the event's title. One host: its mark and name, the
 * name opening an organization's page. More (co-hosts, admins): the marks
 * stacked and the names in a line, which opens the full list, each
 * organization in it opening its page.
 *
 *   Hosted by (I)(µ)(F) IEDC Bootcamp, µLearn and FOCES
 *     ┌ Hosted by ─────────────────────┐
 *     │ (I) IEDC Bootcamp   Host     › │
 *     │ (µ) µLearn          Co-host  › │
 *     └────────────────────────────────┘
 *
 * The list is a native popover: the browser gives Escape, a press outside
 * and focus back to the button. It is placed under the line, and closes
 * when the page scrolls.
 */
export function HostedBy({ hosts }: { hosts: HostedByEntry[] }) {
	const panelId = useId();
	const buttonRef = useRef<HTMLButtonElement>(null);
	const panelRef = useRef<HTMLDivElement>(null);
	const first = hosts[0];
	if (!first) return null;

	const marked = hosts.filter((h) => h.role !== "admin").slice(0, MARKS);
	const line = hostLine(hosts.map((h) => h.name));

	if (hosts.length === 1)
		return (
			<span className={styles.one}>
				<Mark entry={first} />
				<span className={styles.names}>
					{first.handle ? (
						<a href={`/${first.handle}`}>{first.name}</a>
					) : (
						first.name
					)}
				</span>
			</span>
		);

	function place() {
		const button = buttonRef.current;
		const panel = panelRef.current;
		if (!button || !panel) return;
		const gap = 6;
		const edge = 8;
		const box = button.getBoundingClientRect();
		const width = panel.offsetWidth;
		const height = panel.offsetHeight;
		const below = window.innerHeight - box.bottom - gap - edge;
		const top =
			below >= height || box.top < height + gap + edge
				? box.bottom + gap
				: box.top - gap - height;
		const left = Math.min(
			Math.max(edge, box.left),
			window.innerWidth - width - edge,
		);
		panel.style.top = `${Math.round(top)}px`;
		panel.style.left = `${Math.round(left)}px`;
	}

	function onToggle(event: React.SyntheticEvent<HTMLDivElement>) {
		const shown = (event.nativeEvent as ToggleEvent).newState === "open";
		buttonRef.current?.setAttribute("aria-expanded", String(shown));
		if (!shown) return;
		place();
		const hide = () => panelRef.current?.hidePopover();
		const close = (scroll: Event) => {
			if (panelRef.current?.contains(scroll.target as Node)) return;
			hide();
		};
		const ended = (next: Event) => {
			if ((next as ToggleEvent).newState !== "closed") return;
			window.removeEventListener("scroll", close, true);
			window.removeEventListener("resize", hide);
			panelRef.current?.removeEventListener("toggle", ended);
		};
		window.addEventListener("scroll", close, true);
		window.addEventListener("resize", hide);
		panelRef.current?.addEventListener("toggle", ended);
	}

	return (
		<>
			<button
				ref={buttonRef}
				type="button"
				className={styles.button}
				popoverTarget={panelId}
				aria-expanded="false"
				aria-haspopup="dialog"
			>
				<span className={styles.stack}>
					{marked.map((entry) => (
						<Mark key={`${entry.role}:${entry.name}`} entry={entry} />
					))}
				</span>
				<span className={styles.names}>{line}</span>
			</button>
			<div
				ref={panelRef}
				id={panelId}
				popover="auto"
				role="dialog"
				aria-label="Hosted by"
				className={styles.panel}
				onToggle={onToggle}
			>
				<p className={styles.panelTitle} aria-hidden="true">
					Hosted by
				</p>
				<ul className={styles.list}>
					{hosts.map((entry) => {
						const body = (
							<>
								<Mark entry={entry} />
								<span className={styles.who}>
									<span className={styles.name}>{entry.name}</span>
									<span className={styles.role}>{ROLE_LABEL[entry.role]}</span>
								</span>
								{entry.handle ? <RightIcon className={styles.go} /> : null}
							</>
						);
						return (
							<li key={`${entry.role}:${entry.name}`}>
								{entry.handle ? (
									<a className={styles.row} href={`/${entry.handle}`}>
										{body}
									</a>
								) : (
									<span className={styles.row}>{body}</span>
								)}
							</li>
						);
					})}
				</ul>
			</div>
		</>
	);
}
