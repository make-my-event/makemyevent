"use server";

import { recapLinks, recordId } from "@makemyevent/core";
import { revalidatePath } from "next/cache";
import { asUser } from "@/lib/db";
import { publicPageChanged } from "@/lib/public-event";
import { limited } from "@/lib/rate-limit";
import { actingUser } from "@/lib/require-user";

export type RecapResult =
	| { ok: true }
	| { ok: false; message: string; field?: "video" | "album" };

const NOT_ALLOWED =
	"You can't change this event. Ask its owner or an admin for the Organizer role.";

/**
 * The two recap links, as the person signed in, under the event's own
 * update policy (those who manage it). Empty takes a link off. The public
 * page shows them once the event has ended.
 */
export async function saveRecapLinks(
	eventId: string,
	raw: unknown,
): Promise<RecapResult> {
	const user = await actingUser();
	if (!recordId.safeParse(eventId).success)
		return { ok: false, message: "That event was not found. Reload the page." };
	const parsed = recapLinks.safeParse(raw);
	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		const field = issue?.path[0] === "album" ? "album" : "video";
		return {
			ok: false,
			field,
			message: `${field === "album" ? "Photo album" : "Recap video"}: ${issue?.message ?? "Check the link."}`,
		};
	}
	const slow = await limited("event.write", { user: user.id });
	if (slow) return { ok: false, message: slow.message };
	let changed: number;
	try {
		changed = await asUser(user, async (tx) => {
			const [manages] = await tx.$queryRaw<{ ok: boolean }[]>`
				SELECT app.manages_event(${eventId}::uuid) AS ok`;
			if (!manages?.ok) return 0;
			const done = await tx.event.updateMany({
				where: { id: eventId },
				data: {
					recapVideoUrl: parsed.data.video,
					recapAlbumUrl: parsed.data.album,
				},
			});
			return done.count;
		});
	} catch (error) {
		const text = error instanceof Error ? error.message : "";
		if (/row-level security|permission denied/.test(text))
			return { ok: false, message: NOT_ALLOWED };
		throw error;
	}
	if (changed === 0) return { ok: false, message: NOT_ALLOWED };
	publicPageChanged(eventId);
	revalidatePath("/dashboard/[event]/post-event", "layout");
	return { ok: true };
}
