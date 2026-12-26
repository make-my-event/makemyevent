"use server";

import { doorChecksInput, recordId } from "@makemyevent/core";
import { revalidatePath } from "next/cache";
import { asUser } from "@/lib/db";
import { limited } from "@/lib/rate-limit";
import { actingUser } from "@/lib/require-user";

/**
 * Door checks, for those who manage the event: which answers door staff see
 * on a scan, and "Ask before letting in". app.set_door_checks holds every
 * rule (managers only, up to three, never email, phone or a file); this
 * turns its answers into words.
 */

export type DoorChecksResult = { ok: true } | { ok: false; message: string };

const NOT_ALLOWED =
	"You can't change this event's door checks. Ask its owner or an admin for the Organizer role.";
const STALE =
	"One of those questions can't show at the door any more. Reload and pick again.";

/** The database's own words for a refusal, wherever Prisma kept them. */
function said(error: unknown): string {
	if (!(error instanceof Error)) return "";
	const cause = (
		error as {
			meta?: { driverAdapterError?: { cause?: { message?: unknown } } };
		}
	).meta?.driverAdapterError?.cause?.message;
	return `${typeof cause === "string" ? cause : ""} ${error.message}`;
}

export async function saveDoorChecks(
	eventId: string,
	setup: { fields: string[]; confirm: boolean },
): Promise<DoorChecksResult> {
	const user = await actingUser();
	if (!recordId.safeParse(eventId).success)
		return { ok: false, message: "That event was not found." };
	const input = doorChecksInput.safeParse(setup);
	if (!input.success) return { ok: false, message: STALE };
	const slow = await limited("event.write", { user: user.id });
	if (slow) return { ok: false, message: slow.message };
	try {
		await asUser(
			user,
			(tx) =>
				tx.$executeRaw`SELECT app.set_door_checks(${eventId}::uuid,
				${input.data.fields}::uuid[], ${input.data.confirm})`,
		);
	} catch (error) {
		const text = said(error);
		if (/door checks: bad input/.test(text))
			return { ok: false, message: STALE };
		if (/not allowed|permission denied/.test(text))
			return { ok: false, message: NOT_ALLOWED };
		throw error;
	}
	revalidatePath("/dashboard/[event]/scan-qr", "page");
	return { ok: true };
}
