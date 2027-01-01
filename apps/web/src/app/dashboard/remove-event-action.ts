"use server";

import { recordId } from "@makemyevent/core";
import { revalidatePath } from "next/cache";
import { asUser } from "@/lib/db";
import { publicPageChanged } from "@/lib/public-event";
import { limited } from "@/lib/rate-limit";
import { actingUser, sensitiveAction } from "@/lib/require-user";

/** What removing an event takes with it, for the warning before it. */
export type RemovalSummary =
	| {
			ok: true;
			/** Everyone who registered, cancelled guests included. */
			guests: number;
			/** Of those, the ones who paid: their order keeps their name and email. */
			paidGuests: number;
			checkIns: number;
			/** Co-hosts, admins, organisers and volunteers. */
			team: number;
	  }
	| { ok: false; message: string };

export type RemoveResult = { ok: true } | { ok: false; message: string };

const NOT_YOURS = "Only the event’s owner can remove it.";

/** Counted under the owner's own row-level security, which shows them all. */
export async function removalSummary(eventId: string): Promise<RemovalSummary> {
	const user = await actingUser();
	if (!recordId.safeParse(eventId).success)
		return { ok: false, message: "That event was not found." };
	// Asked only on the way to removing it: counted with the event's writes.
	const slow = await limited("event.write", { user: user.id });
	if (slow) return { ok: false, message: slow.message };
	return asUser(user, async (tx) => {
		const event = await tx.event.findUnique({
			where: { id: eventId },
			select: { hostUserId: true },
		});
		if (!event || event.hostUserId !== user.id)
			return { ok: false, message: NOT_YOURS };
		const guests = await tx.registration.count({ where: { eventId } });
		const paidGuests = await tx.registration.count({
			where: { eventId, source: "paid" },
		});
		const checkIns = await tx.checkIn.count({ where: { eventId } });
		const team = await tx.eventMember.count({ where: { eventId } });
		return { ok: true, guests, paidGuests, checkIns, team };
	});
}

/** The database's refusals (20261204120000_remove_event), said plainly. */
const REFUSALS: [RegExp, string][] = [
	[/remove: not yours/, NOT_YOURS],
	[
		/remove: not over/,
		"Only a completed or cancelled event, or one whose end date has passed, can be removed.",
	],
	[
		/remove: payment in progress/,
		"Someone is paying for a ticket right now. Try again in a few minutes.",
	],
	[
		/sub-event: main event has sub-events/,
		"This event has sub-events. Move them out or remove them first, from its Sub-events section.",
	],
	[
		/remove: two-step/,
		"Enter your two-step sign-in code first, then remove the event again.",
	],
];

/**
 * Removes an event that is over, for good: app.remove_event() erases its
 * guests' personal data and hides it from everyone, keeping its orders and
 * audit log as the law requires. Drafts are deleted by deleteEvent instead.
 *
 * It erases people's data, so it needs two-step sign-in.
 */
export async function removeEvent(eventId: string): Promise<RemoveResult> {
	if (!recordId.safeParse(eventId).success)
		return { ok: false, message: "That event was not found." };
	const user = await sensitiveAction("/dashboard");

	const slow = await limited("event.write", { user: user.id });
	if (slow) return { ok: false, message: slow.message };

	try {
		const slug = await asUser(user, async (tx) => {
			const event = await tx.event.findUnique({
				where: { id: eventId },
				select: { slug: true },
			});
			await tx.$queryRaw`SELECT app.remove_event(${eventId}::uuid)`;
			return event?.slug ?? null;
		});
		publicPageChanged(eventId, ...(slug ? [slug] : []));
		revalidatePath("/dashboard", "layout");
		return { ok: true };
	} catch (error) {
		const text = error instanceof Error ? error.message : "";
		for (const [pattern, message] of REFUSALS)
			if (pattern.test(text)) return { ok: false, message };
		throw error;
	}
}
