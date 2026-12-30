"use client";

import {
	useEffect,
	useId,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { HoverLink } from "@/components/hover-link";
import { useCurrentMarker } from "@/components/use-current-marker";
import styles from "./event-shell.module.css";
import { SIDEBAR_COOKIE } from "./sidebar-cookie";
import { SidebarIcon } from "./sidebar-icons";

/** One entry in a side panel. */
export type SidePanelItem = {
	/** Compared with `current` to mark the open one. */
	key: string;
	href: string;
	label: string;
	Icon: (props: { className?: string | undefined }) => React.ReactNode;
	/** Named but not built yet: tagged Soon. */
	soon?: boolean;
	/** Drawn in place but not a link yet (its access is still being read). */
	inert?: boolean;
};

/** Phones: the same width the stylesheet switches at. */
const NARROW = "(max-width: 767px)";

function subscribeNarrow(onChange: () => void) {
	const query = window.matchMedia(NARROW);
	query.addEventListener("change", onChange);
	return () => query.removeEventListener("change", onChange);
}

/**
 * A dashboard's side panel (an event's, an organization's): a toggle at the
 * top, then every section.
 *
 * Open, it shows icons and names. Closed, it is a rail of icons; the names
 * stay in the markup for screen readers and appear beside an icon on hover or
 * keyboard focus.
 *
 * Wide screens push the page over and remember the choice in a cookie, so the
 * server draws the right width on the next load and nothing shifts. Phones
 * always start on the rail, and opening it lays the list over the page, which
 * is too narrow to share; it closes again on a choice, Escape, or a press
 * outside it. The two states are kept apart so one never leaks into the
 * other when a window is resized.
 */
export function SidePanel({
	label,
	items,
	current,
	defaultExpanded,
}: {
	/** The navigation's accessible name: "Event", "Organization". */
	label: string;
	items: readonly SidePanelItem[];
	/** The key of the open section. */
	current: string;
	defaultExpanded: boolean;
}) {
	const navId = useId();
	const [expanded, setExpanded] = useState(defaultExpanded);
	const [drawerOpen, setDrawerOpen] = useState(false);
	const narrow = useSyncExternalStore(
		subscribeNarrow,
		() => window.matchMedia(NARROW).matches,
		() => false,
	);
	const open = narrow ? drawerOpen : expanded;

	const wrapRef = useRef<HTMLDivElement>(null);
	const buttonRef = useRef<HTMLButtonElement>(null);

	function toggle() {
		if (narrow) {
			setDrawerOpen((value) => !value);
			return;
		}
		const next = !expanded;
		setExpanded(next);
		// biome-ignore lint/suspicious/noDocumentCookie: one non-sensitive layout preference; the server reads it to draw the right width first time
		document.cookie = `${SIDEBAR_COOKIE}=${next ? "expanded" : "collapsed"}; path=/; max-age=31536000; samesite=lax`;
	}

	// The phone drawer closes on Escape, a press outside it, and on growing
	// past phone width, where it would otherwise reopen as the wide layout.
	useEffect(() => {
		if (!drawerOpen) return;
		if (!narrow) {
			setDrawerOpen(false);
			return;
		}
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			setDrawerOpen(false);
			buttonRef.current?.focus();
		};
		const onPointerDown = (event: PointerEvent) => {
			if (!wrapRef.current?.contains(event.target as Node))
				setDrawerOpen(false);
		};
		document.addEventListener("keydown", onKey);
		document.addEventListener("pointerdown", onPointerDown);
		return () => {
			document.removeEventListener("keydown", onKey);
			document.removeEventListener("pointerdown", onPointerDown);
		};
	}, [drawerOpen, narrow]);

	// Phones: keep the open section's chip in view, centred, whenever it
	// changes. Within the strip only; the page does not move.
	const stripRef = useRef<HTMLElement>(null);
	const navRef = useRef<HTMLElement>(null);
	useCurrentMarker(navRef, current);
	useCurrentMarker(stripRef, current);
	// biome-ignore lint/correctness/useExhaustiveDependencies: re-centres on purpose whenever the open section changes
	useEffect(() => {
		const strip = stripRef.current;
		const chosen = strip?.querySelector<HTMLElement>('[aria-current="page"]');
		if (!strip || !chosen || strip.scrollWidth <= strip.clientWidth) return;
		strip.scrollTo({
			left: chosen.offsetLeft - (strip.clientWidth - chosen.offsetWidth) / 2,
			behavior: "instant",
		});
	}, [current]);

	return (
		<div
			className={styles.sidebar}
			data-expanded={expanded}
			data-drawer={drawerOpen}
		>
			<div className={styles.panel} ref={wrapRef}>
				<button
					type="button"
					ref={buttonRef}
					className={`${styles.item} ${styles.toggle}`}
					aria-expanded={open}
					aria-controls={navId}
					onClick={toggle}
				>
					<SidebarIcon className={styles.icon} />
					<span className={styles.label}>Sidebar</span>
					<span className={styles.tip} aria-hidden="true">
						{open ? "Collapse sidebar" : "Expand sidebar"}
					</span>
				</button>

				<nav ref={navRef} className={styles.nav} id={navId} aria-label={label}>
					<span className={styles.marker} aria-hidden="true" />
					<ul className={styles.list}>
						{items.map((item) => (
							<li key={item.key}>
								<Entry
									item={item}
									className={styles.item}
									current={item.key === current}
									onClick={() => setDrawerOpen(false)}
								>
									<item.Icon className={styles.icon} />
									<span className={styles.label}>{item.label}</span>
									{item.soon ? (
										<span className={styles.soonTag}>Soon</span>
									) : null}
									<span className={styles.tip} aria-hidden="true">
										{item.soon ? `${item.label} (soon)` : item.label}
									</span>
								</Entry>
							</li>
						))}
					</ul>
				</nav>
			</div>

			{/* Phones: the same sections as a strip of chips under the page's
			    header, so the cards get the full width. The stylesheet shows
			    one or the other; the hidden one is out of the page entirely. */}
			<nav ref={stripRef} className={styles.strip} aria-label={label}>
				<span className={styles.chipMarker} aria-hidden="true" />
				{items.map((item) => (
					<Entry
						key={item.key}
						item={item}
						className={styles.chip}
						current={item.key === current}
					>
						<item.Icon className={styles.chipIcon} />
						{item.label}
						{item.soon ? <span className={styles.soonTag}>Soon</span> : null}
					</Entry>
				))}
			</nav>
		</div>
	);
}

/** A section's link, or, while it cannot be opened yet, the same box inert. */
function Entry({
	item,
	className,
	current,
	onClick,
	children,
}: {
	item: SidePanelItem;
	className: string | undefined;
	current: boolean;
	onClick?: () => void;
	children: React.ReactNode;
}) {
	if (item.inert)
		return (
			<span className={className} aria-disabled="true">
				{children}
			</span>
		);
	return (
		<HoverLink
			className={className}
			href={item.href}
			aria-current={current ? "page" : undefined}
			{...(onClick ? { onClick } : {})}
		>
			{children}
		</HoverLink>
	);
}
