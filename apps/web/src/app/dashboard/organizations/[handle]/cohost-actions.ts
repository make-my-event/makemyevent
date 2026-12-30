"use server";

import { recordId } from "@makemyevent/core";
import { revalidatePath } from "next/cache";
import { asUser } from "@/lib/db";
import { publicPageChangedAt } from "@/lib/public-event";
import { publicOrgChanged } from "@/lib/public-org";
import { limited } from "@/lib/rate-limit";
import { sensitiveAction } from "@/lib/require-user";
import type { CurrentUser } from "@/lib/supabase/identity";
import { settingsPath } from "./load-org";

/**
 * Overview → Co-hosting: the organization's answers. Each calls a database
 * function that checks, as the person signed in, that they are the
 * organization's owner or an admin at their full sign-in.
 */

export type CohostAnswer = { ok: true } | { ok: false; message: string };

const NOT_ALLOWED =
	"Only the organization’s owner and admins can answer co-host requests.";

async function run(
	user: CurrentUser,
	handle: string,
	rowId: string,
	slug: string,
	kind: "accept" | "decline" | "leave",
): Promise<CohostAnswer> {
	if (!recordId.safeParse(rowId).success)
		return { ok: false, message: "That request wasn’t found." };
	try {
		await asUser(user, (tx) =>
			kind === "leave"
				? tx.$executeRaw`SELECT app.leave_cohost(${rowId}::uuid)`
				: tx.$executeRaw`SELECT app.answer_cohost(${rowId}::uuid, ${kind === "accept"})`,
		);
	} catch (error) {
		if (error instanceof Error && error.message.includes("cohost: not allowed"))
			return { ok: false, message: NOT_ALLOWED };
		throw error;
	}
	revalidatePath(settingsPath(handle));
	// Hosted by on the event page, and the list on the organization's page.
	if (kind !== "decline") {
		await publicPageChangedAt(slug);
		publicOrgChanged(handle);
	}
	return { ok: true };
}

export async function acceptCohost(
	handle: string,
	rowId: string,
	slug: string,
): Promise<CohostAnswer> {
	const user = await sensitiveAction(settingsPath(handle), "self");
	const slow = await limited("event.write", { user: user.id });
	if (slow) return { ok: false, message: slow.message };
	return run(user, handle, rowId, slug, "accept");
}

export async function declineCohost(
	handle: string,
	rowId: string,
	slug: string,
): Promise<CohostAnswer> {
	const user = await sensitiveAction(settingsPath(handle), "self");
	const slow = await limited("event.write", { user: user.id });
	if (slow) return { ok: false, message: slow.message };
	return run(user, handle, rowId, slug, "decline");
}

export async function leaveCohost(
	handle: string,
	rowId: string,
	slug: string,
): Promise<CohostAnswer> {
	const user = await sensitiveAction(settingsPath(handle), "self");
	const slow = await limited("event.write", { user: user.id });
	if (slow) return { ok: false, message: slow.message };
	return run(user, handle, rowId, slug, "leave");
}
