import type { Metadata } from "next";
import { eventOver } from "@/lib/after-event";
import { env } from "@/lib/env";
import { loadManagedEvent } from "../../load-event";
import { PostEventBackLink } from "../back-link";
import page from "../email/email-page.module.css";
import { RecapForm } from "./recap-form";

export const metadata: Metadata = {
	title: "Photos and recap",
	robots: { index: false, follow: false },
};

type Props = { params: Promise<{ event: string }> };

/**
 * Post Event → Photos and recap: two links, the recap video and the full
 * photo album. Links only, by the user's choice: photos stay wherever the
 * organizer keeps them (Google Photos, Drive…), none are uploaded here.
 */
export default async function PhotosPage({ params }: Props) {
	const { event: slug } = await params;
	const event = await loadManagedEvent(slug, "post-event");
	const over = eventOver(event);
	const ended = over !== null && over <= new Date();
	const set = [event.recapVideoUrl, event.recapAlbumUrl].filter(Boolean).length;
	// Guests see the event page only once it is published.
	const live = event.status === "published" || event.status === "completed";
	const showing = ended && live;

	return (
		<main>
			<PostEventBackLink slug={event.slug} />
			<header className={page.head}>
				<h2 className={page.title}>Photos and recap</h2>
				<p className={page.status}>
					<span className={page.state}>
						{set === 0 ? "Not added" : showing ? "Showing" : "Added"}
					</span>
					{set === 0
						? "Optional."
						: showing
							? "On the event page."
							: !live
								? "On the event page once it's published and has ended."
								: "On the event page once it ends."}
				</p>
			</header>
			<RecapForm
				eventId={event.id}
				saved={{
					video: event.recapVideoUrl ?? "",
					album: event.recapAlbumUrl ?? "",
				}}
				eventUrl={`${env.appUrl}/event/${encodeURIComponent(event.slug)}`}
				over={showing}
			/>
		</main>
	);
}
