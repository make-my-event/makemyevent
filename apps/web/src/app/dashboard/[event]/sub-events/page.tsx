import type { Metadata } from "next";
import { asUser } from "@/lib/db";
import { env } from "@/lib/env";
import styles from "../event-shell.module.css";
import { eventPhase } from "../event-phase";
import { loadManagedEvent } from "../load-event";
import { type SubEventRow, SubEventsCard } from "./sub-events-card";

export const metadata: Metadata = {
	title: "Sub-events",
	robots: { index: false, follow: false },
};

type Props = { params: Promise<{ event: string }> };

/**
 * Sub-events: a main event's own events (a fest's competitions, workshops,
 * talks), each with its own page, tickets, form and guests. One query: the
 * sub-events in time order, through the (parent_id, starts_at) index, each
 * with its tickets' counts, which a trigger keeps (a read, not a count).
 */
export default async function SubEventsPage({ params }: Props) {
	const { event: slug } = await params;
	const event = await loadManagedEvent(slug, "sub-events");

	const [subs, own] = await asUser(event.viewer, (tx) =>
		Promise.all([
			tx.event.findMany({
				where: { parentId: event.id },
				orderBy: [
					{ startsAt: { sort: "asc", nulls: "last" } },
					{ title: "asc" },
				],
				select: {
					id: true,
					slug: true,
					title: true,
					status: true,
					startsAt: true,
					endsAt: true,
					timeZone: true,
					format: true,
					venueName: true,
					capacity: true,
					ticketTypes: { select: { registeredCount: true } },
				},
			}),
			tx.event.findUniqueOrThrow({
				where: { id: event.id },
				select: { mainRegistration: true },
			}),
		]),
	);

	const now = new Date();
	const rows: SubEventRow[] = subs.map((sub) => ({
		id: sub.id,
		slug: sub.slug,
		title: sub.title,
		phase: eventPhase(
			{ ...sub, published: sub.status !== "draft", status: sub.status },
			now,
		),
		startsAt: sub.startsAt ? sub.startsAt.toISOString() : null,
		timeZone: sub.timeZone ?? event.timeZone ?? "UTC",
		place:
			sub.format === "online"
				? "Online"
				: sub.format === "hybrid" && sub.venueName
					? `${sub.venueName}, and online`
					: sub.venueName,
		registered: sub.ticketTypes.reduce(
			(sum, t) => sum + Number(t.registeredCount),
			0,
		),
		capacity: sub.capacity === null ? null : Number(sub.capacity),
		url: `${env.appUrl}/event/${sub.slug}`,
	}));

	return (
		<main>
			<h2 className={styles.srOnly}>Sub-events</h2>
			<SubEventsCard
				eventId={event.id}
				slug={event.slug}
				title={event.title}
				timeZone={event.timeZone ?? "UTC"}
				canMove={event.role === "owner" || event.role === "admin"}
				mainRegistration={own.mainRegistration}
				rows={rows}
			/>
		</main>
	);
}
