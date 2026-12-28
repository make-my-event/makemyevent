import type { Metadata } from "next";
import { asUser } from "@/lib/db";
import styles from "../event-shell.module.css";
import { loadManagedEvent } from "../load-event";
import { type GoodieRow, GoodiesPanel } from "./goodies-panel";

export const metadata: Metadata = {
	title: "Goodies",
	robots: { index: false, follow: false },
};

type Props = { params: Promise<{ event: string }> };

/**
 * Goodies: what guests are handed on the day (a T-shirt, a kit, lunch), how
 * many each gets, how many there are and how many have gone. Staff hand
 * them out from Scan QR. One query: a handful of items, each summed over
 * its own hand-outs through the (goodie_id, event_id) index.
 */
export default async function GoodiesPage({ params }: Props) {
	const { event: slug } = await params;
	const event = await loadManagedEvent(slug, "goodies");

	const [items, days] = await asUser(event.viewer, (tx) =>
		Promise.all([
			tx.$queryRaw<
				{
					id: string;
					name: string;
					each_count: number;
					stock: number | null;
					each_day: boolean;
					all_tickets: boolean;
					retired: boolean;
					given: number;
					people: number;
					ticket_ids: string[];
				}[]
			>`
				SELECT g.id::text, g.name, g.each_count, g.stock, g.each_day,
				       g.all_tickets, g.retired_at IS NOT NULL AS retired,
				       coalesce((SELECT sum(h.units) FROM goodie_handouts h
				                  WHERE h.goodie_id = g.id AND h.event_id = g.event_id
				                    AND h.undone_at IS NULL), 0)::int AS given,
				       (SELECT count(*) FROM goodie_handouts h
				         WHERE h.goodie_id = g.id AND h.event_id = g.event_id
				           AND h.undone_at IS NULL)::int AS people,
				       coalesce((SELECT array_agg(t.ticket_type_id::text)
				                   FROM event_goodie_tickets t
				                  WHERE t.goodie_id = g.id), '{}') AS ticket_ids
				  FROM event_goodies g
				 WHERE g.event_id = ${event.id}::uuid
				 ORDER BY g.retired_at IS NOT NULL, g.position, g.created_at`,
			tx.eventDay.count({ where: { eventId: event.id } }),
		]),
	);

	const rows: GoodieRow[] = items.map((g) => ({
		id: g.id,
		name: g.name,
		eachCount: g.each_count,
		stock: g.stock,
		eachDay: g.each_day,
		allTickets: g.all_tickets,
		ticketIds: g.ticket_ids,
		retired: g.retired,
		given: g.given,
		people: g.people,
	}));

	return (
		<main>
			<h2 className={styles.srOnly}>Goodies</h2>
			<GoodiesPanel
				eventId={event.id}
				exportHref={`/dashboard/${encodeURIComponent(event.slug)}/goodies/export`}
				scanHref={`/dashboard/${encodeURIComponent(event.slug)}/scan-qr`}
				timeZone={event.timeZone}
				multiDay={days > 1}
				tickets={event.ticketTypes.map((t) => ({ id: t.id, name: t.name }))}
				goodies={rows}
			/>
		</main>
	);
}
