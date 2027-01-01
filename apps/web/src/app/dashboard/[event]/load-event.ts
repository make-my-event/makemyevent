import "server-only";
import type { EventRole } from "@makemyevent/core";
import { notFound } from "next/navigation";
import type { Person } from "@makemyevent/db";
import { cache } from "react";
import { asUser } from "@/lib/db";
import { requireUser, twoStepFirst } from "@/lib/require-user";
import { type CurrentUser, getCurrentUser } from "@/lib/supabase/identity";
import { claimInvites } from "../claim-invites";
import { FINANCE_SECTION, opensSection, SUB_EVENTS_SECTION } from "./sections";

/**
 * One query for the event, the reader's role on it, and what the sections
 * share: its own fields and its ticket types.
 */
async function queryEvent(slug: string, user: CurrentUser) {
	const found = await asUser(user, async (tx) => {
		const event = await tx.event.findUnique({
			where: { slug },
			select: {
				id: true,
				slug: true,
				title: true,
				status: true,
				hostUserId: true,
				startsAt: true,
				endsAt: true,
				timeZone: true,
				capacity: true,
				// The Event Page tab's own fields: small, and on the same row.
				listed: true,
				registrationPausedAt: true,
				posterPath: true,
				posterAlt: true,
				logoPath: true,
				// Post Event → Photos and recap.
				recapVideoUrl: true,
				recapAlbumUrl: true,
				// What Publish checks first (publish-check.ts).
				format: true,
				venueName: true,
				onlineUrl: true,
				currency: true,
				// Its main event, when it is a sub-event (20270121090000_sub_events).
				// Null also when the reader can't see the main event.
				parent: { select: { id: true, slug: true, title: true, listed: true } },
				// Its own sub-events' places taken, for the header's total: the
				// counts a trigger keeps, a read of at most 30 events' tickets.
				subEvents: {
					select: { ticketTypes: { select: { registeredCount: true } } },
				},
				_count: {
					select: {
						// Guests not yet told it is cancelled: before cancelling, everyone
						// holding or waiting for a place. Through the cancel-notice index.
						registrations: {
							where: { status: { not: "cancelled" }, cancelNoticeSentAt: null },
						},
						// Published sub-events, which cancelling it cancels too.
						subEvents: { where: { status: "published" } },
					},
				},
				// A handful per event, on an (event_id, position) index; the
				// Overview and Tickets sections both show them.
				ticketTypes: {
					select: {
						id: true,
						name: true,
						capacity: true,
						// Kept by a trigger; a read, not a count.
						registeredCount: true,
						inviteOnly: true,
						// Paid or free: invites on a paid one say how they paid.
						priceMinor: true,
						// One, group or team: Guests shows team names.
						booking: true,
					},
					orderBy: [{ position: "asc" }, { createdAt: "asc" }],
				},
			},
		});
		if (!event) return null;
		// Once cancelled, also the places its refund cancelled, whose guests
		// must still be told (app.cancel_notices_due, as cancel-notices.ts
		// sends them).
		if (event.status === "cancelled") {
			const [left] = await tx.$queryRaw<{ n: number }[]>`
				SELECT count(*)::int AS n
				FROM app.cancel_notices_due(${event.id}::uuid, 100000)`;
			event._count.registrations = left?.n ?? 0;
		}
		// Their role, as every policy sees it: the database's one answer, two
		// steps and private drafts included. A published event is readable by
		// anyone, so this, not finding it, says they run it.
		// And whether they may see its money, which their role alone does not
		// say (app.finance_access).
		const [row] = await tx.$queryRaw<
			{
				role: EventRole | null;
				finance: boolean;
				parentRole: EventRole | null;
			}[]
		>`
			SELECT app.team_role(${event.id}::uuid) AS role,
			       app.finance_access(${event.id}::uuid) AS finance,
			       app.team_role(${event.parent?.id ?? null}::uuid) AS "parentRole"
		`;
		return {
			event,
			role: row?.role ?? null,
			finance: row?.finance ?? false,
			// Whether the header links to the main event's dashboard.
			parentRole: row?.parentRole ?? null,
		};
	});
	if (!found?.role) return null;
	const { event: rest, role, finance, parentRole } = found;
	// viewer: who is reading, for the section's own queries, which must run
	// as them (never as the host) so their role's limits apply.
	const viewer: Person = {
		id: user.id,
		aal: user.aal,
		hasAuthenticator: user.hasAuthenticator,
	};
	return { ...rest, role, finance, parentRole, viewer };
}

export type ManagedEvent = NonNullable<Awaited<ReturnType<typeof queryEvent>>>;

/**
 * The event for this request, shared by the layout's header and the
 * section's page through cache().
 *
 * Not found, or not theirs: they may have been invited and not yet claimed
 * it (they followed the dashboard link from the host). Claiming runs then,
 * once, and the event is looked up again; anyone else gets the same answer
 * as before.
 */
const resolveEvent = cache(
	async (slug: string, user: CurrentUser): Promise<ManagedEvent | null> => {
		const found = await queryEvent(slug, user);
		if (found) return found;
		const claimed = await asUser(user, (tx) => claimInvites(tx, user));
		return claimed > 0 ? queryEvent(slug, user) : null;
	},
);

/**
 * The event a dashboard section is about, for someone on its team whose role
 * opens that section. This is the gate: every section's page calls it.
 *
 * Signed out goes to sign-in and back, and whoever still has a code to enter
 * or an authenticator to set up goes there and back. Not on the team, or a section their
 * role does not open: "not found", the same answer as an address that does
 * not exist, so the dashboard never confirms that someone else's event is
 * there.
 */
export async function loadManagedEvent(
	slug: string,
	section: string,
): Promise<ManagedEvent & { twoStepHref: string | null }> {
	const here = `/dashboard/${encodeURIComponent(slug)}/${section}`;
	const user = await requireUser(here, "team");
	const event = await resolveEvent(slug, user);
	if (
		!event ||
		!opensSection(event.role, section) ||
		(section === FINANCE_SECTION && !event.finance) ||
		(section === SUB_EVENTS_SECTION && event.parent)
	)
		notFound();
	// Only the owner of a private draft gets here without the second step:
	// where they would bring someone in, they are sent to set it up.
	return { ...event, twoStepHref: twoStepFirst(user, here) };
}

/**
 * The same event for the layout (its header and sidebar), without the
 * gate's answers: the layout does not know which section was asked for, so
 * it shows nothing and leaves sign-in and "not found" to the page.
 */
export async function findManagedEvent(
	slug: string,
): Promise<ManagedEvent | null> {
	const user = await getCurrentUser();
	return user ? resolveEvent(slug, user) : null;
}
