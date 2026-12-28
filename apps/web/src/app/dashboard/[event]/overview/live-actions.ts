"use server";

import { recordId } from "@makemyevent/core";
import { asUser } from "@/lib/db";
import { actingUser } from "@/lib/require-user";

/**
 * The newest confirmed registration's id, for the Overview to ask every few
 * seconds whether anyone new has registered. One row off the
 * (event_id, created_at DESC, id DESC) index, under the viewer's row-level
 * security: someone not on the event's team gets null.
 */
export async function newestRegistration(
	eventId: string,
): Promise<string | null> {
	const user = await actingUser();
	if (!recordId.safeParse(eventId).success) return null;
	const row = await asUser(user, (tx) =>
		tx.registration.findFirst({
			where: { eventId, status: "confirmed" },
			orderBy: [{ createdAt: "desc" }, { id: "desc" }],
			select: { id: true },
		}),
	);
	return row?.id ?? null;
}
