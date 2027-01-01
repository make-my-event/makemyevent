"use server";

import {
	EVENT_TITLE_MAX,
	numberedSlug,
	recordId,
	slugFromTitle,
} from "@makemyevent/core";
import { Prisma } from "@makemyevent/db";
import { revalidatePath } from "next/cache";
import { asUser } from "@/lib/db";
import { publicPageChanged } from "@/lib/public-event";
import { limited } from "@/lib/rate-limit";
import { actingUser } from "@/lib/require-user";

/**
 * Sub-events section's writes: add one, move an event in, move one out.
 * Each is one database function (20270121090000_sub_events) run as the person
 * signed in; the database decides who may and keeps the rules (one level,
 * same owner, at most 30). This only turns its refusals into words.
 */

export type SubEventResult =
	| { ok: true; href?: string }
	| { ok: false; message: string };

/** An event that could be moved in, for the Move an event in popup. */
export type MoveInChoice = {
	id: string;
	title: string;
	status: string;
	startsAt: string | null;
	timeZone: string | null;
	registered: number;
	/** Why it can't be chosen, or null. */
	blocked: string | null;
};

const NOT_FOUND = "That wasn’t found. Reload the page and try again.";

const REFUSALS: [RegExp, string][] = [
	[
		/sub-event: not yours/,
		"You can’t do that here. Ask the event’s owner or an admin.",
	],
	[
		/sub-event: limit/,
		"An event can have at most 30 sub-events. Remove one to add another.",
	],
	[
		/sub-event: one level|sub-event: has sub-events/,
		"That event has sub-events of its own, so it can’t be a sub-event.",
	],
	[/sub-event: already in one/, "That event is already part of another event."],
	[
		/sub-event: other owner/,
		"Only events from the same organization (or your own, for a personal event) can be moved in.",
	],
	[
		/sub-event: main event closed/,
		"This event is cancelled or completed, so it can’t take sub-events.",
	],
	[/sub-event: removed/, "That event was removed."],
	[/sub-event: not in one/, "That event isn’t a sub-event any more."],
	[
		/two-step|aal2|permission denied|row-level security/,
		"Enter your two-step sign-in code first, then try again.",
	],
];

function said(error: unknown): string {
	const text = error instanceof Error ? error.message : "";
	for (const [pattern, words] of REFUSALS) if (pattern.test(text)) return words;
	console.error("sub-events", error);
	return "That didn’t work. Try again in a moment.";
}

/** The section and both public pages show the change. */
function changed(mainSlug: string, ...eventIds: string[]) {
	revalidatePath(`/dashboard/${encodeURIComponent(mainSlug)}/sub-events`);
	revalidatePath("/dashboard");
	for (const id of eventIds) publicPageChanged(id);
}

/** Numbered addresses tried before a random ending, as Duplicate does. */
const NUMBERED_ATTEMPTS = 20;

/**
 * A new draft sub-event with this name, sharing the main event's place,
 * time zone, currency and form. Opens its Event Page next, where its own
 * time, room and tickets are set.
 */
export async function addSubEvent(
	mainId: string,
	mainSlug: string,
	title: string,
): Promise<SubEventResult> {
	if (!recordId.safeParse(mainId).success)
		return { ok: false, message: NOT_FOUND };
	const name = typeof title === "string" ? title.trim() : "";
	if (name === "") return { ok: false, message: "Give the sub-event a name." };
	if (name.length > EVENT_TITLE_MAX)
		return {
			ok: false,
			message: `Keep the name to ${EVENT_TITLE_MAX} characters.`,
		};
	const user = await actingUser();
	const slow = await limited("event.create", { user: user.id });
	if (slow) return { ok: false, message: slow.message };

	const base = slugFromTitle(name);
	try {
		for (let attempt = 1; attempt <= NUMBERED_ATTEMPTS + 1; attempt++) {
			const slug =
				attempt <= NUMBERED_ATTEMPTS
					? numberedSlug(base, attempt)
					: numberedSlug(base, 1000 + Math.floor(Math.random() * 9000));
			const id = await asUser(user, async (tx) => {
				const rows = await tx.$queryRaw<{ id: string | null }[]>`
					SELECT app.create_sub_event(${mainId}::uuid, ${slug}, ${name})::text AS id`;
				return rows[0]?.id ?? null;
			});
			if (id) {
				changed(mainSlug, mainId);
				return {
					ok: true,
					href: `/dashboard/${encodeURIComponent(slug)}/edit`,
				};
			}
		}
	} catch (error) {
		return { ok: false, message: said(error) };
	}
	return { ok: false, message: "No free address was found. Try another name." };
}

/**
 * Events that could be moved in: the same organization's (or, for a
 * personal event, the host's own personal ones) that haven't happened yet,
 * each marked when it can't be. The database checks again on Move in.
 */
export async function moveInChoices(
	mainId: string,
): Promise<
	{ ok: true; choices: MoveInChoice[] } | { ok: false; message: string }
> {
	if (!recordId.safeParse(mainId).success)
		return { ok: false, message: NOT_FOUND };
	const user = await actingUser();
	const slow = await limited("event.write", { user: user.id });
	if (slow) return { ok: false, message: slow.message };
	return asUser(user, async (tx) => {
		const main = await tx.event.findUnique({
			where: { id: mainId },
			select: { organizationId: true, hostUserId: true },
		});
		if (!main) return { ok: false, message: NOT_FOUND };
		const rows = await tx.$queryRaw<
			{
				id: string;
				title: string;
				status: string;
				starts_at: Date | null;
				time_zone: string | null;
				parent_id: string | null;
				has_subs: boolean;
				role: string | null;
				registered: number;
			}[]
		>`
			SELECT e.id, e.title, e.status, e.starts_at, e.time_zone, e.parent_id,
			       EXISTS (SELECT 1 FROM events c WHERE c.parent_id = e.id) AS has_subs,
			       app.team_role(e.id) AS role,
			       coalesce((SELECT sum(t.registered_count) FROM ticket_types t
			                  WHERE t.event_id = e.id), 0)::int AS registered
			FROM events e
			WHERE e.id <> ${mainId}::uuid
			  AND e.status IN ('draft', 'published')
			  -- Not one that has already happened.
			  AND coalesce(e.ends_at, e.starts_at, 'infinity') > now()
			  AND ${
					main.organizationId
						? Prisma.sql`e.organization_id = ${main.organizationId}::uuid`
						: Prisma.sql`e.organization_id IS NULL AND e.host_user_id = ${main.hostUserId}::uuid`
				}
			ORDER BY e.starts_at NULLS LAST, e.title
			LIMIT 200`;
		const choices: MoveInChoice[] = rows
			.filter((row) => row.role !== null)
			.map((row) => ({
				id: row.id,
				title: row.title,
				status: row.status,
				startsAt: row.starts_at ? row.starts_at.toISOString() : null,
				timeZone: row.time_zone,
				registered: row.registered,
				blocked:
					row.parent_id === mainId
						? "Already a sub-event here"
						: row.parent_id
							? "Already part of another event"
							: row.has_subs
								? "Has sub-events of its own"
								: row.role !== "owner" && row.role !== "admin"
									? "You’re not its owner or an admin"
									: null,
			}));
		return { ok: true, choices };
	});
}

/** Moves an event in: its page, tickets and guests stay as they are. */
export async function moveSubEventIn(
	mainId: string,
	mainSlug: string,
	targetId: string,
): Promise<SubEventResult> {
	if (
		!recordId.safeParse(mainId).success ||
		!recordId.safeParse(targetId).success
	)
		return { ok: false, message: NOT_FOUND };
	const user = await actingUser();
	const slow = await limited("event.write", { user: user.id });
	if (slow) return { ok: false, message: slow.message };
	try {
		await asUser(
			user,
			(tx) =>
				tx.$executeRaw`SELECT app.move_sub_event_in(${mainId}::uuid, ${targetId}::uuid)`,
		);
	} catch (error) {
		return { ok: false, message: said(error) };
	}
	changed(mainSlug, mainId, targetId);
	return { ok: true };
}

/** Moves a sub-event out: it stays, as an event on its own. */
export async function moveSubEventOut(
	mainId: string,
	mainSlug: string,
	targetId: string,
): Promise<SubEventResult> {
	if (
		!recordId.safeParse(mainId).success ||
		!recordId.safeParse(targetId).success
	)
		return { ok: false, message: NOT_FOUND };
	const user = await actingUser();
	const slow = await limited("event.write", { user: user.id });
	if (slow) return { ok: false, message: slow.message };
	try {
		await asUser(
			user,
			(tx) => tx.$executeRaw`SELECT app.move_sub_event_out(${targetId}::uuid)`,
		);
	} catch (error) {
		return { ok: false, message: said(error) };
	}
	changed(mainSlug, mainId, targetId);
	return { ok: true };
}

/**
 * Whether the main event takes registrations itself too, beside its
 * sub-events (20270124090000). Off, its page lists the events where its
 * Register card was and the database refuses a registration on it.
 */
export async function setMainRegistration(
	mainId: string,
	mainSlug: string,
	turnOn: boolean,
): Promise<SubEventResult> {
	if (!recordId.safeParse(mainId).success || typeof turnOn !== "boolean")
		return { ok: false, message: NOT_FOUND };
	const user = await actingUser();
	const slow = await limited("event.write", { user: user.id });
	if (slow) return { ok: false, message: slow.message };
	try {
		await asUser(
			user,
			(tx) =>
				tx.$executeRaw`SELECT app.set_main_registration(${mainId}::uuid, ${turnOn})`,
		);
	} catch (error) {
		return { ok: false, message: said(error) };
	}
	changed(mainSlug, mainId);
	return { ok: true };
}
