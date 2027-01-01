"use server";

import { recordId } from "@makemyevent/core";
import { Prisma } from "@makemyevent/db";
import { revalidatePath } from "next/cache";
import { asUser } from "@/lib/db";
import { limited } from "@/lib/rate-limit";
import { sensitiveAction } from "@/lib/require-user";

const HAS_SUB_EVENTS =
	"This event has sub-events. Move them out or delete them first, from its Sub-events section.";

export type DeleteEventResult = { ok: true } | { ok: false; message: string };

/**
 * Deletes a draft event, for good: its tickets, invites, team and the guests
 * the team added go with it (20270119090000_delete_draft_guests).
 *
 * Runs as the person signed in, under row-level security, which allows it
 * only to the event's owner and only while it is a draft. A published event
 * has people holding tickets; it is cancelled, never deleted, and the
 * database refuses whatever this code is sent. A refusal reads as nothing
 * deleted.
 */
export async function deleteEvent(eventId: string): Promise<DeleteEventResult> {
	const user = await sensitiveAction("/dashboard", "self");
	if (!recordId.safeParse(eventId).success)
		return { ok: false, message: "That event was not found." };

	const slow = await limited("event.write", { user: user.id });
	if (slow) return { ok: false, message: slow.message };

	let count: number;
	try {
		({ count } = await asUser(user, (tx) =>
			tx.event.deleteMany({ where: { id: eventId } }),
		));
	} catch (error) {
		// A main event keeps its sub-events (20270121090000_sub_events).
		if (
			error instanceof Error &&
			/sub-event: main event has sub-events/.test(error.message)
		)
			return { ok: false, message: HAS_SUB_EVENTS };
		// Something that touched money (an order, refund or withdrawal) keeps
		// the event; say so rather than fail the page.
		if (
			error instanceof Prisma.PrismaClientKnownRequestError &&
			error.code === "P2003"
		)
			return {
				ok: false,
				message:
					"This event has payment records, so it can’t be deleted. Cancel it from the status menu instead.",
			};
		throw error;
	}
	if (count === 0)
		return {
			ok: false,
			message:
				"Only the owner can delete an event, and only while it is a draft.",
		};

	revalidatePath("/dashboard");
	return { ok: true };
}
