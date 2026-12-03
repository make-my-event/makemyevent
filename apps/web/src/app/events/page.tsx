import { directoryQuery, readDirectoryFilters } from "@makemyevent/core";
import { Suspense } from "react";
import backdrop from "@/app/dashboard/backdrop.module.css";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { directoryCities } from "@/lib/event-directory";
import { publicPageMetadata } from "@/lib/site";
import { DirectoryControls } from "./controls";
import styles from "./directory.module.css";
import { Results, ResultsSkeleton } from "./results";

/**
 * The events directory: /events. Every listed, published event, as cards
 * that open its page.
 *
 *   Events                                   (heading, one line on what it is)
 *   [ search ................ ] [ city ] [ sort ]
 *   [Upcoming|Past] [Any time|Weekend|Month] [formats] [prices] [ ] [view]
 *   57 upcoming events
 *   [card] [card] [card] [card]
 *   ...
 *   ‹ 1 2 3 ›
 *
 * The filters live in the address (packages/core/src/directory.ts), so a
 * filtered list can be shared and the back button steps through choices.
 * The heading and controls paint at once; the results stream in behind
 * a skeleton the size of the cards.
 */

export const metadata = publicPageMetadata({
	path: "/events",
	title: "Events",
	description:
		"Find workshops, meetups, screenings and more hosted on MakeMyEvent, and register in a minute.",
});

type Props = {
	searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function EventsPage({ searchParams }: Props) {
	const filters = readDirectoryFilters(await searchParams);
	// The cities list is cached for minutes; a failure only hides the filter.
	const cities = await directoryCities().catch(() => [] as string[]);

	return (
		<>
			<SiteHeader />
			<div className={backdrop.backdrop} aria-hidden="true" />
			<main className={styles.page} id="main">
				<header className={styles.intro}>
					<h1 className={styles.title}>Events</h1>
					<p className={styles.lede}>
						Public events you can register for, from organizers on MakeMyEvent.
					</p>
				</header>

				<DirectoryControls filters={filters} cities={cities}>
					<Suspense
						key={directoryQuery({ ...filters, view: "grid" })}
						fallback={<ResultsSkeleton view={filters.view} />}
					>
						<Results filters={filters} />
					</Suspense>
				</DirectoryControls>
			</main>
			<SiteFooter />
		</>
	);
}
