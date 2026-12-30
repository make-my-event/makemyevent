"use server";

import { recordId } from "@makemyevent/core";
import { Prisma } from "@makemyevent/db";
import { redirect } from "next/navigation";
import { asUser } from "@/lib/db";
import { publicOrgChanged } from "@/lib/public-org";
import { limited } from "@/lib/rate-limit";
import { actingUser, sensitiveAction } from "@/lib/require-user";
import { removeImages } from "@/lib/storage";
import { PERSONAL_HREF } from "../../../types";
import { settingsPath } from "../load-org";

/**
 * Danger zone: hand the organization on, delete it, or leave its team. Each
 * runs as the person signed in, under the database's rules (migration
 * 20261212090000_organization_team): only the owner hands on or deletes, a
 * deletion is refused while the organization hosts events, and the database
 * writes each to the audit log itself. The checks here are for words.
 */

export type DangerResult = { ok: false; message: string } | null;

const WRONG_HANDLE = "Type the organization’s slug exactly to confirm.";

function confirmed(form: FormData, handle: string): boolean {
	const typed = form.get("confirm");
	return typeof typed === "string" && typed.trim().toLowerCase() === handle;
}

/** The database's refusals from app.transfer_organization, said plainly. */
const TRANSFER_REFUSALS: [RegExp, string][] = [
	[/transfer: not yours/, "Only the owner can hand the organization on."],
	[
		/transfer: two-step/,
		"Enter your two-step sign-in code first, then hand the organization on again.",
	],
	[
		/transfer: not an admin/,
		"Choose an admin who has joined: they must have signed in once.",
	],
	[
		/org: too many/,
		"That admin already owns 5 organizations, the most one person can. Choose another admin.",
	],
];

/**
 * Makes a joined admin the owner. The old owner stays on as an admin, so
 * they land on Team members afterwards.
 */
export async function transferOrganization(
	orgId: string,
	handle: string,
	_previous: DangerResult,
	form: FormData,
): Promise<DangerResult> {
	const page = settingsPath(handle, "danger");
	// Needs the second step: sent to set it up, and back, rather than refused.
	const user = await sensitiveAction(page);
	const memberId = form.get("memberId");
	if (!recordId.safeParse(orgId).success)
		return { ok: false, message: "That organization was not found." };
	if (typeof memberId !== "string" || !recordId.safeParse(memberId).success)
		return { ok: false, message: "Choose who to hand it to." };
	if (!confirmed(form, handle)) return { ok: false, message: WRONG_HANDLE };

	const slow = await limited("event.write", { user: user.id });
	if (slow) return { ok: false, message: slow.message };

	try {
		await asUser(
			user,
			(tx) =>
				tx.$queryRaw`SELECT app.transfer_organization(${orgId}::uuid, ${memberId}::uuid)`,
		);
	} catch (error) {
		const text = error instanceof Error ? error.message : "";
		const refusal = TRANSFER_REFUSALS.find(([pattern]) => pattern.test(text));
		if (refusal) return { ok: false, message: refusal[1] };
		throw error;
	}

	// The hub shows "Edit profile" to its owner.
	publicOrgChanged(handle);
	redirect(`${settingsPath(handle)}#team`);
}

/**
 * Deletes the organization: its profile, links, team and page. Refused while
 * it hosts events, which say it is their host. The logo goes once the row
 * has.
 */
export async function deleteOrganization(
	orgId: string,
	handle: string,
	_previous: DangerResult,
	form: FormData,
): Promise<DangerResult> {
	const user = await sensitiveAction(settingsPath(handle, "danger"), "self");
	if (!recordId.safeParse(orgId).success)
		return { ok: false, message: "That organization was not found." };
	if (!confirmed(form, handle)) return { ok: false, message: WRONG_HANDLE };

	const slow = await limited("event.write", { user: user.id });
	if (slow) return { ok: false, message: slow.message };

	let logoPath: string | null;
	try {
		const outcome = await asUser(user, async (tx) => {
			const org = await tx.organization.findUnique({
				where: { id: orgId },
				select: { logoPath: true },
			});
			if (!org) return "missing" as const;
			// Only the owner's delete finds the row (organizations_delete).
			const { count } = await tx.organization.deleteMany({
				where: { id: orgId },
			});
			return count === 0 ? ("refused" as const) : { logoPath: org.logoPath };
		});
		if (outcome === "missing")
			return { ok: false, message: "That organization was not found." };
		if (outcome === "refused")
			return { ok: false, message: "Only the owner can delete it." };
		logoPath = outcome.logoPath;
	} catch (error) {
		// events.organization_id is RESTRICT: it still hosts events.
		if (
			(error instanceof Prisma.PrismaClientKnownRequestError &&
				error.code === "P2003") ||
			(error instanceof Error &&
				error.message.includes("events_organization_id_fkey"))
		)
			return {
				ok: false,
				message:
					"It still hosts events, so it can’t be deleted. Delete its drafts first; published events stay.",
			};
		throw error;
	}

	if (logoPath) await removeImages([`${logoPath}-256.webp`]).catch(() => {});
	publicOrgChanged(handle);
	// Personal: /dashboard may remember the organization just deleted.
	redirect(PERSONAL_HREF);
}

/** Leaves the team: anyone but the owner, who hands it on first. */
export async function leaveOrganization(
	orgId: string,
	handle: string,
	_previous: DangerResult,
	_form: FormData,
): Promise<DangerResult> {
	const user = await actingUser(settingsPath(handle, "danger"));
	if (!recordId.safeParse(orgId).success)
		return { ok: false, message: "That organization was not found." };

	const slow = await limited("event.write", { user: user.id });
	if (slow) return { ok: false, message: slow.message };

	const { count } = await asUser(user, (tx) =>
		tx.organizationMember.deleteMany({
			where: { organizationId: orgId, userId: user.id },
		}),
	);
	if (count === 0)
		return { ok: false, message: "You’re not on this organization’s team." };

	// Personal: /dashboard may remember the organization just left.
	redirect(PERSONAL_HREF);
}
