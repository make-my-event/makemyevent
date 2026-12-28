import {
	groupName,
	readForm,
	readGuestQuery,
	utcToZoned,
	recordId,
} from "@makemyevent/core";
import type { Metadata } from "next";
import { cookies } from "next/headers";
import { asUser } from "@/lib/db";
import { emailConfigured } from "@/lib/email";
import { masterKey } from "@/lib/pass-token";
import styles from "../event-shell.module.css";
import { choiceSplit } from "../choice-split";
import { checkInDay } from "../check-in-day";
import { doorCountFor } from "../scan-qr/door-count";
import { glanceFor, registeredTotal } from "../glance-for";
import { loadManagedEvent } from "../load-event";
import { GlanceCard } from "../overview/glance";
import { columnsCookie, readColumns } from "./columns-cookie";
import { columnsOf, guestPage } from "./guests-data";
import { GuestsList } from "./guests-list";
import { LiveRefresh } from "@/components/live-refresh";

export const metadata: Metadata = {
	title: "Guests",
	robots: { index: false, follow: false },
};

/** Seconds its actions may run: an import, or a batch of emailed passes. */
export const maxDuration = 60;

type Props = {
	params: Promise<{ event: string }>;
	searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/**
 * Guests: the Glance, invites and the blocklist, and everyone registered,
 * searchable and filterable, each opened in a panel to check them in.
 *
 * The list's search, filters and page are in the address, so a filtered
 * list reloads, and can be shared with the team, as it was.
 */
export default async function GuestsPage({ params, searchParams }: Props) {
	const [{ event: slug }, raw, store] = await Promise.all([
		params,
		searchParams,
		cookies(),
	]);
	const event = await loadManagedEvent(slug, "guests");
	const query = readGuestQuery(raw);
	// ?guest=…: open on that guest, as Overview's and the door's links do.
	const openGuest =
		typeof raw.guest === "string" && recordId.safeParse(raw.guest).success
			? raw.guest
			: null;

	const data = await asUser(event.viewer, async (tx) => {
		const fields = await tx.formField.findMany({
			where: { eventId: event.id, archivedAt: null },
			orderBy: { position: "asc" },
			select: {
				id: true,
				kind: true,
				core: true,
				label: true,
				placeholder: true,
				help: true,
				required: true,
				settings: true,
				showIf: true,
			},
		});
		const page = await guestPage(tx, event.id, query, fields);
		// The cards' counts and the Glance's "last registered": each on an
		// index of its own.
		const latest = await tx.registration.findFirst({
			where: { eventId: event.id, status: "confirmed" },
			orderBy: [{ createdAt: "desc" }, { id: "desc" }],
			select: { createdAt: true },
		});
		const invited = await tx.registration.count({
			where: {
				eventId: event.id,
				source: "invite",
				status: { not: "cancelled" },
			},
		});
		const blocked = await tx.blockedContact.count({
			where: { eventId: event.id },
		});
		const checkedIn = await tx.checkIn.count({ where: { eventId: event.id } });
		// Group Guests: on or off, and how many groups.
		const grouping = await tx.event.findUnique({
			where: { id: event.id },
			select: {
				groupsEnabled: true,
				groups: {
					orderBy: { position: "asc" },
					select: { id: true, position: true, name: true },
				},
			},
		});
		// Needs approval: applications waiting (registrations_review_queue_idx),
		// and whether the event takes, or took, any.
		const pending = await tx.registration.count({
			where: { eventId: event.id, status: "pending" },
		});
		const takesApplications =
			pending > 0 ||
			(await tx.ticketType.count({
				where: { eventId: event.id, needsApproval: true },
			})) > 0 ||
			(await tx.registration.findFirst({
				where: {
					eventId: event.id,
					OR: [{ approvedAt: { not: null } }, { status: "rejected" }],
				},
				select: { id: true },
			})) !== null;
		// With check-out scan on: who is inside now, from the door's own
		// shared count (a few seconds old at most).
		const day = await checkInDay(tx, event.id);
		const inside =
			day.ok && day.checkout
				? (await doorCountFor(tx, event.id, day.dayId, true)).inside
				: null;
		// One ticket: the Summary splits by the form's choice question.
		const split =
			event.ticketTypes.length === 1
				? await choiceSplit(tx, event.id, registeredTotal(event))
				: null;
		return {
			fields,
			page,
			split,
			latest: latest?.createdAt ?? null,
			invited,
			blocked,
			groups: {
				enabled: grouping?.groupsEnabled ?? false,
				list: (grouping?.groups ?? []).map((group) => ({
					id: group.id,
					name: groupName(group),
				})),
			},
			checkedIn,
			inside,
			applications: { show: takesApplications, pending },
		};
	});

	const now = new Date();
	const glance = glanceFor(event, data.latest, now, data.split);
	const tones = Object.fromEntries(
		glance.types.map((type) => [type.id, type.tone]),
	);
	const canManage = event.role !== "volunteer";
	const columns = columnsOf(data.fields);
	const read = readForm(data.fields);
	const form = read.ok ? read.fields : [];

	return (
		<main>
			<h2 className={styles.srOnly}>Guests</h2>
			{/* New registrations and check-ins appear on their own. */}
			<LiveRefresh />
			<GlanceCard
				glance={glance}
				timeZone={event.timeZone}
				limitHref={
					canManage
						? `/dashboard/${encodeURIComponent(event.slug)}/edit#capacity`
						: undefined
				}
				checkedIn={data.checkedIn}
				inside={data.inside}
			/>
			<GuestsList
				eventId={event.id}
				query={query}
				form={form}
				invited={data.invited}
				blocked={data.blocked}
				canManage={canManage}
				twoStepHref={event.twoStepHref}
				emailReady={emailConfigured() && masterKey() !== null}
				blocklistHref={`/dashboard/${encodeURIComponent(event.slug)}/guests/blocklist`}
				groups={data.groups}
				groupsHref={`/dashboard/${encodeURIComponent(event.slug)}/guests/groups`}
				rows={data.page.rows}
				total={data.page.total}
				next={data.page.next}
				tickets={event.ticketTypes.map((type) => ({
					id: type.id,
					name: type.name,
					tone: tones[type.id] ?? "rest",
					priceMinor: type.priceMinor.toString(),
				}))}
				columns={columns}
				initialColumns={readColumns(
					store.get(columnsCookie(event.id))?.value,
					columns,
				)}
				timeZone={event.timeZone}
				eventDates={eventDates(event)}
				now={now}
				applications={data.applications}
				openGuest={openGuest}
			/>
		</main>
	);
}

/**
 * The event's first and last days on its own clock, as the database counts
 * them (ending at midnight ends the day before), and the time it starts.
 */
function eventDates(event: {
	startsAt: Date | null;
	endsAt: Date | null;
	timeZone: string | null;
}) {
	if (!event.startsAt || !event.endsAt) return null;
	const zone = event.timeZone ?? "UTC";
	const start = utcToZoned(event.startsAt, zone);
	return {
		first: start.date,
		last: utcToZoned(new Date(event.endsAt.getTime() - 1), zone).date,
		startTime: start.time,
	};
}
