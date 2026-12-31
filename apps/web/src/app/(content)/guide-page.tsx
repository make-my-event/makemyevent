import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { breadcrumbs, graph, JsonLd, webPage } from "@/components/json-ld";
import { LastUpdated } from "@/components/last-updated";
import type { Guide } from "@/lib/guides";
import { publicPageMetadata } from "@/lib/site";
import styles from "../content.module.css";
import guide from "./guide.module.css";

/** Where a guide lives: the section's address and name, for links and the trail. */
export type GuideSection = {
	base: "/use-cases" | "/compare";
	name: string;
};

export function guideMetadata(section: GuideSection, page: Guide): Metadata {
	return publicPageMetadata({
		path: `${section.base}/${page.slug}`,
		title: page.title,
		description: page.description,
	});
}

/**
 * Products side by side, MakeMyEvent first. Narrow screens scroll it
 * sideways, so it is focusable for keyboard users.
 */
export function ComparisonTable({
	caption,
	products,
	rows,
}: {
	caption: string;
	products: readonly string[];
	rows: readonly { label: string; cells: readonly string[] }[];
}) {
	return (
		<div className={`${guide.tableWrap} ${guide.tableCard}`}>
			{/* The title sits outside the part that scrolls, so a phone never
			    cuts it off with the table. */}
			<h2 id="comparison-caption" className={guide.tableTitle}>
				{caption}
			</h2>
			<section
				className={guide.scroller}
				aria-labelledby="comparison-caption"
				// biome-ignore lint/a11y/noNoninteractiveTabindex: a table that scrolls sideways must be reachable by keyboard (WCAG 2.1.1)
				tabIndex={0}
			>
				<table
					className={`${guide.table} ${products.length > 2 ? guide.wide : ""}`}
					aria-labelledby="comparison-caption"
				>
					<thead>
						<tr>
							<th scope="col">
								<span className={guide.srOnly}>Feature</span>
							</th>
							{products.map((name) => (
								<th key={name} scope="col">
									{name}
								</th>
							))}
						</tr>
					</thead>
					<tbody>
						{rows.map((row) => (
							<tr key={row.label}>
								<th scope="row">{row.label}</th>
								{row.cells.map((cell, i) => (
									<td key={products[i]}>{cell}</td>
								))}
							</tr>
						))}
					</tbody>
				</table>
			</section>
		</div>
	);
}

const checkedFormat = new Intl.DateTimeFormat("en-IN", {
	day: "numeric",
	month: "long",
	year: "numeric",
	timeZone: "UTC",
});

/**
 * A use-case or comparison page: the answer first, then the detail. Static,
 * so it is served from the CDN; the call to action is a plain link for the
 * same reason (Create Event signs a visitor in first).
 */
export function GuidePage({
	section,
	page,
	related,
}: {
	section: GuideSection;
	page: Guide;
	related: readonly Guide[];
}) {
	const path = `${section.base}/${page.slug}`;
	const others = related.filter((other) => other.slug !== page.slug);

	return (
		<main className={styles.page}>
			<JsonLd
				data={graph(
					webPage({
						path,
						name: page.title,
						description: page.description,
						dateModified: page.updated,
					}),
					breadcrumbs([
						{ name: "Home", path: "/" },
						{ name: section.name, path: section.base },
						{ name: page.label, path },
					]),
				)}
			/>
			<div className={styles.inner}>
				<div className={styles.column}>
					<nav aria-label="Breadcrumb" className={guide.trail}>
						<ol>
							<li>
								<Link href="/">Home</Link>
							</li>
							<li>
								<Link href={section.base}>{section.name}</Link>
							</li>
							<li aria-current="page">{page.label}</li>
						</ol>
					</nav>

					<h1 className={styles.h1}>{page.h1}</h1>
					<LastUpdated date={page.updated} />
					<p className={styles.lede}>{page.lede}</p>

					<div className={guide.actions}>
						<a
							className={`${guide.button} ${guide.primary}`}
							href="/events/new"
						>
							Create an event
						</a>
						<Link
							className={`${guide.button} ${guide.secondary}`}
							href="/pricing"
						>
							See pricing
						</Link>
					</div>

					<section className={guide.answer} aria-labelledby="in-short">
						<h2 id="in-short" className={guide.answerLabel}>
							In short
						</h2>
						<p>{page.answer}</p>
					</section>
				</div>

				{page.comparison && (
					<ComparisonTable
						caption={`MakeMyEvent and ${page.comparison.them}, side by side`}
						products={["MakeMyEvent", page.comparison.them]}
						rows={page.comparison.rows.map((row) => ({
							label: row.label,
							cells: [row.us, row.them],
						}))}
					/>
				)}

				<div className={styles.column}>
					<div className={styles.body}>
						{page.sections.map((part) => (
							<section key={part.heading}>
								<h2>{part.heading}</h2>
								{part.paragraphs?.map((text) => (
									<p key={text}>{text}</p>
								))}
								{part.points && (
									<ul>
										{part.points.map((point) => (
											<li key={point}>{point}</li>
										))}
									</ul>
								)}
							</section>
						))}

						<h2>Questions</h2>
						{page.questions.map((item) => (
							<section key={item.q}>
								<h3>{item.q}</h3>
								<p>{item.a}</p>
							</section>
						))}

						{page.sources && page.checked && (
							<>
								<h2>Sources</h2>
								<p>
									Facts about other products come from their own pages, read on{" "}
									<time dateTime={page.checked}>
										{checkedFormat.format(new Date(page.checked))}
									</time>
									. Prices and features change, so check the latest there.
									Spotted something out of date?{" "}
									<Link href="/contact">Tell us</Link>.
								</p>
								<ul>
									{page.sources.map((source) => (
										<li key={source.url}>
											<a href={source.url} rel="noopener" target="_blank">
												{source.label}
											</a>
										</li>
									))}
								</ul>
							</>
						)}

						{others.length > 0 && (
							<>
								<h2>More {section.name.toLowerCase()}</h2>
								<ul>
									{others.map((other) => (
										<li key={other.slug}>
											<Link href={`${section.base}/${other.slug}`}>
												{other.label}
											</Link>
										</li>
									))}
								</ul>
							</>
						)}
					</div>
				</div>
			</div>
		</main>
	);
}

/** The list page for a section: every guide in it, with its one-line pitch. */
export function GuideIndex({
	section,
	h1,
	lede,
	description,
	updated,
	pages,
	children,
	cardsHeading,
}: {
	section: GuideSection;
	h1: string;
	lede: string;
	/** The page's meta description, repeated in its structured data. */
	description: string;
	/** When the page's words last changed (lib/page-dates.ts). */
	updated: string;
	pages: readonly Guide[];
	/** Shown between the lede and the list, such as a summary table. */
	children?: ReactNode;
	cardsHeading?: string;
}) {
	return (
		<main className={styles.page}>
			<JsonLd
				data={graph(
					webPage({
						path: section.base,
						name: section.name,
						description,
						dateModified: updated,
					}),
					breadcrumbs([
						{ name: "Home", path: "/" },
						{ name: section.name, path: section.base },
					]),
				)}
			/>
			<div className={styles.inner}>
				<div className={styles.column}>
					<h1 className={styles.h1}>{h1}</h1>
					<LastUpdated date={updated} />
					<p className={styles.lede}>{lede}</p>
				</div>
				{children}
				{cardsHeading && <h2 className={guide.cardsHeading}>{cardsHeading}</h2>}
				<ul className={guide.cards}>
					{pages.map((page) => (
						<li key={page.slug} className={guide.card}>
							<h2 className={guide.cardTitle}>
								<Link href={`${section.base}/${page.slug}`}>{page.label}</Link>
							</h2>
							<p className={guide.cardText}>{page.lede}</p>
						</li>
					))}
				</ul>
			</div>
		</main>
	);
}
