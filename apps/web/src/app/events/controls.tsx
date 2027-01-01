"use client";

import {
	DIRECTORY_QUERY_MAX,
	type DirectoryFilters,
	directoryQuery,
} from "@makemyevent/core";
import { useRouter } from "next/navigation";
import {
	type ReactNode,
	useEffect,
	useId,
	useRef,
	useState,
	useTransition,
} from "react";
import {
	CloseIcon,
	FilterIcon,
	GridIcon,
	RowsIcon,
	SearchIcon,
} from "@/components/icons";
import styles from "./directory.module.css";
import { useOnline } from "@/components/ui/use-online";
import { Select } from "@/components/ui/select";

/**
 * The directory's filters, and the results they wrap.
 *
 * A plain GET form to /events, so it works before (and without) the
 * script: Enter in the search, or Apply, loads the filtered page. With the
 * script, each choice moves to its address at once, as a new history entry
 * so Back returns to the last choice; typing in the search waits for a
 * pause and replaces the entry instead of adding one per letter. While a
 * new list loads, the old one stays, dimmed and marked busy.
 */

type Option<T extends string> = { value: T; label: string };

const TIMES: Option<DirectoryFilters["time"]>[] = [
	{ value: "upcoming", label: "Upcoming" },
	{ value: "past", label: "Past" },
];
const RANGES: Option<DirectoryFilters["range"]>[] = [
	{ value: "any", label: "Any time" },
	{ value: "weekend", label: "This weekend" },
	{ value: "month", label: "This month" },
];
const FORMATS: Option<DirectoryFilters["format"]>[] = [
	{ value: "all", label: "All formats" },
	{ value: "in-person", label: "In person" },
	{ value: "online", label: "Online" },
];
const PRICES: Option<DirectoryFilters["price"]>[] = [
	{ value: "all", label: "Any price" },
	{ value: "free", label: "Free" },
	{ value: "paid", label: "Paid" },
];

const SEARCH_PAUSE_MS = 350;

export function DirectoryControls({
	filters,
	cities,
	children,
}: {
	filters: DirectoryFilters;
	cities: string[];
	children: ReactNode;
}) {
	const id = useId();
	const router = useRouter();
	const [pending, startTransition] = useTransition();
	// Shown at once, before the new page arrives.
	const [shown, setShown] = useState(filters);
	const [query, setQuery] = useState(filters.q);
	const offline = !useOnline();
	const [open, setOpen] = useState(false);
	const toggleRef = useRef<HTMLButtonElement>(null);
	const typing = useRef<ReturnType<typeof setTimeout> | null>(null);
	const searchRef = useRef<HTMLInputElement>(null);

	// A new address (Back, a page link, a card's filter link): follow it.
	const current = directoryQuery(filters);
	// biome-ignore lint/correctness/useExhaustiveDependencies: keyed on the address, which captures every filter
	useEffect(() => {
		setShown(filters);
		if (document.activeElement !== searchRef.current) setQuery(filters.q);
	}, [current]);

	useEffect(
		() => () => {
			if (typing.current) clearTimeout(typing.current);
		},
		[],
	);

	// Escape inside the open panel closes it, and the keyboard goes back
	// to the button that opened it.
	useEffect(() => {
		if (!open) return;
		const close = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			const panel = document.getElementById(`${id}panel`);
			if (!panel?.contains(document.activeElement)) return;
			setOpen(false);
			toggleRef.current?.focus();
		};
		document.addEventListener("keydown", close);
		return () => document.removeEventListener("keydown", close);
	}, [open, id]);

	function go(next: DirectoryFilters, mode: "push" | "replace") {
		setShown(next);
		const href = `/events${directoryQuery(next)}`;
		startTransition(() => {
			if (mode === "push") router.push(href, { scroll: false });
			else router.replace(href, { scroll: false });
		});
	}

	/** A filter changed: back to the first page. The view keeps the page. */
	function choose(change: Partial<DirectoryFilters>) {
		const keepsPage = Object.keys(change).every((key) => key === "view");
		go(
			{
				...shown,
				q: query.trim(),
				...change,
				...(keepsPage ? {} : { page: 1 }),
			},
			"push",
		);
	}

	function type(value: string) {
		setQuery(value);
		if (typing.current) clearTimeout(typing.current);
		typing.current = setTimeout(() => {
			const q = value.trim();
			if (q !== shown.q) go({ ...shown, q, page: 1 }, "replace");
		}, SEARCH_PAUSE_MS);
	}

	// The filters inside the panel that differ from their defaults.
	const active = [
		shown.range !== "any",
		shown.format !== "all",
		shown.price !== "all",
		shown.city !== "",
		shown.sort !== "soonest",
		shown.available,
	].filter(Boolean).length;

	const cityOptions =
		shown.city &&
		!cities.some((c) => c.toLowerCase() === shown.city.toLowerCase())
			? [shown.city, ...cities]
			: cities;

	return (
		<>
			<form
				className={styles.controls}
				action="/events"
				method="get"
				aria-label="Filter events"
				onSubmit={(event) => {
					event.preventDefault();
					if (typing.current) clearTimeout(typing.current);
					go({ ...shown, q: query.trim(), page: 1 }, "push");
				}}
			>
				<div className={styles.controlRow}>
					<div className={styles.search}>
						<label className={styles.srOnly} htmlFor={`${id}q`}>
							Search events
						</label>
						<SearchIcon className={styles.searchIcon} />
						<input
							ref={searchRef}
							id={`${id}q`}
							className={styles.searchInput}
							type="search"
							name="q"
							value={query}
							maxLength={DIRECTORY_QUERY_MAX}
							placeholder="Search events, cities, organizers"
							autoComplete="off"
							enterKeyHint="search"
							spellCheck={false}
							onChange={(event) => type(event.target.value)}
						/>
						{query ? (
							<button
								type="button"
								className={styles.searchClear}
								onClick={() => {
									if (typing.current) clearTimeout(typing.current);
									setQuery("");
									go({ ...shown, q: "", page: 1 }, "replace");
									searchRef.current?.focus();
								}}
							>
								<CloseIcon />
								<span className={styles.srOnly}>Clear search</span>
							</button>
						) : null}
					</div>

					<div className={styles.rowEnd}>
						<Segments
							legend="When"
							name="time"
							options={TIMES}
							value={shown.time}
							onChange={(time) =>
								choose({ time, ...(time === "past" ? { range: "any" } : {}) })
							}
						/>

						<button
							ref={toggleRef}
							type="button"
							className={styles.filtersButton}
							aria-expanded={open}
							aria-controls={`${id}panel`}
							onClick={() => setOpen((was) => !was)}
						>
							<FilterIcon />
							Filters
							{active > 0 ? (
								<span className={styles.filtersCount}>
									{active}
									<span className={styles.srOnly}> on</span>
								</span>
							) : null}
						</button>

						<fieldset className={styles.views}>
							<legend className={styles.srOnly}>Show as</legend>
							<ViewOption
								name="view"
								value="grid"
								label="Grid"
								icon={<GridIcon />}
								checked={shown.view === "grid"}
								onChange={() => choose({ view: "grid" })}
							/>
							<ViewOption
								name="view"
								value="compact"
								label="Compact"
								icon={<RowsIcon />}
								checked={shown.view === "compact"}
								onChange={() => choose({ view: "compact" })}
							/>
						</fieldset>
					</div>
				</div>

				{/* The other filters. Closed until asked for; open without the
				    script, since nothing else could open it. */}
				<div
					id={`${id}panel`}
					className={styles.panel}
					data-filter-panel=""
					hidden={!open}
				>
					{shown.time === "upcoming" ? (
						<Group label="Date">
							<Segments
								legend="Date"
								name="range"
								options={RANGES}
								value={shown.range}
								onChange={(range) => choose({ range })}
							/>
						</Group>
					) : null}
					<Group label="Format">
						<Segments
							legend="Format"
							name="format"
							options={FORMATS}
							value={shown.format}
							onChange={(format) => choose({ format })}
						/>
					</Group>
					<Group label="Price">
						<Segments
							legend="Price"
							name="price"
							options={PRICES}
							value={shown.price}
							onChange={(price) => choose({ price })}
						/>
					</Group>
					{cityOptions.length > 0 ? (
						<Group label="City" htmlFor={`${id}city`}>
							<Select
								fit
								id={`${id}city`}
								className={styles.select}
								name="city"
								value={shown.city}
								onChange={(event) => choose({ city: event.target.value })}
							>
								<option value="">All cities</option>
								{cityOptions.map((city) => (
									<option key={city} value={city}>
										{city}
									</option>
								))}
							</Select>
						</Group>
					) : null}
					<Group label="Sort" htmlFor={`${id}sort`}>
						<Select
							fit
							id={`${id}sort`}
							className={styles.select}
							name="sort"
							value={shown.sort}
							onChange={(event) =>
								choose({
									sort: event.target.value === "newest" ? "newest" : "soonest",
								})
							}
						>
							<option value="soonest">
								{shown.time === "past" ? "Latest first" : "Soonest first"}
							</option>
							<option value="newest">Recently added</option>
						</Select>
					</Group>
					<div className={styles.panelEnd}>
						{shown.time === "upcoming" ? (
							<label className={styles.check}>
								<input
									type="checkbox"
									name="available"
									value="1"
									checked={shown.available}
									onChange={(event) =>
										choose({ available: event.target.checked })
									}
								/>
								Hide sold out
							</label>
						) : null}
						{active > 0 ? (
							<button
								type="button"
								className={styles.clear}
								onClick={() =>
									choose({
										range: "any",
										format: "all",
										price: "all",
										city: "",
										sort: "soonest",
										available: false,
									})
								}
							>
								Clear filters
							</button>
						) : null}
					</div>
				</div>

				<noscript>
					<style>{"[data-filter-panel]{display:flex!important}"}</style>
					<button type="submit" className={styles.primary}>
						Apply filters
					</button>
				</noscript>
			</form>

			{offline ? (
				<p className={styles.offline} role="status">
					You’re offline. The list below may be out of date, and filters will
					load once you’re back online.
				</p>
			) : null}

			<div
				className={styles.results}
				aria-busy={pending}
				data-pending={pending || undefined}
			>
				{children}
			</div>
		</>
	);
}

/** A visible name over one filter in the panel. */
function Group({
	label,
	htmlFor,
	children,
}: {
	label: string;
	htmlFor?: string;
	children: ReactNode;
}) {
	return (
		<div className={styles.group}>
			{htmlFor ? (
				<label className={styles.groupLabel} htmlFor={htmlFor}>
					{label}
				</label>
			) : (
				// The fieldset's own legend names it for screen readers.
				<span className={styles.groupLabel} aria-hidden="true">
					{label}
				</span>
			)}
			{children}
		</div>
	);
}

function Segments<T extends string>({
	legend,
	name,
	options,
	value,
	onChange,
}: {
	legend: string;
	name: string;
	options: Option<T>[];
	value: T;
	onChange: (value: T) => void;
}) {
	return (
		<fieldset className={styles.segmented}>
			<legend className={styles.srOnly}>{legend}</legend>
			{options.map((option) => (
				<label key={option.value} className={styles.segment}>
					<input
						type="radio"
						name={name}
						value={option.value}
						checked={value === option.value}
						onChange={() => onChange(option.value)}
					/>
					<span>{option.label}</span>
				</label>
			))}
		</fieldset>
	);
}

function ViewOption({
	name,
	value,
	label,
	icon,
	checked,
	onChange,
}: {
	name: string;
	value: string;
	label: string;
	icon: ReactNode;
	checked: boolean;
	onChange: () => void;
}) {
	return (
		<label className={styles.segment} title={label}>
			<input
				type="radio"
				name={name}
				value={value}
				checked={checked}
				onChange={onChange}
			/>
			<span>
				{icon}
				<span className={styles.srOnly}>{label}</span>
			</span>
		</label>
	);
}
