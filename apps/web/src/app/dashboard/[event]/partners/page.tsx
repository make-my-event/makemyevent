import { isSponsorSize } from "@makemyevent/core";
import type { Metadata } from "next";
import { asUser } from "@/lib/db";
import { imageUrl } from "@/lib/storage";
import styles from "../event-shell.module.css";
import { loadManagedEvent } from "../load-event";
import { type SponsorTierRow, SponsorsCard } from "./sponsors-card";

export const metadata: Metadata = {
	title: "Partners & Sponsors",
	robots: { index: false, follow: false },
};

type Props = { params: Promise<{ event: string }> };

/**
 * Partners & Sponsors: the organizer's tiers and the sponsors in them, shown
 * on the public event page after Location. One query: the tiers in order,
 * each with its sponsors, through the (event_id, position) indexes.
 */
export default async function PartnersPage({ params }: Props) {
	const { event: slug } = await params;
	const event = await loadManagedEvent(slug, "partners");

	const tiers = await asUser(event.viewer, (tx) =>
		tx.eventSponsorTier.findMany({
			where: { eventId: event.id },
			orderBy: { position: "asc" },
			select: {
				id: true,
				name: true,
				size: true,
				sponsors: {
					orderBy: { position: "asc" },
					select: { id: true, name: true, url: true, logoPath: true },
				},
			},
		}),
	);

	const rows: SponsorTierRow[] = tiers.map((tier) => ({
		id: tier.id,
		name: tier.name,
		size: isSponsorSize(tier.size) ? tier.size : "medium",
		sponsors: tier.sponsors.map((sponsor) => ({
			...sponsor,
			logoUrl: sponsor.logoPath ? imageUrl(sponsor.logoPath) : null,
		})),
	}));

	return (
		<main>
			<h2 className={styles.srOnly}>Partners & Sponsors</h2>
			<SponsorsCard eventId={event.id} slug={event.slug} tiers={rows} />
		</main>
	);
}
