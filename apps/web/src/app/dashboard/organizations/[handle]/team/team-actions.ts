"use server";

import {
	addMemberInput,
	type MemberRole,
	memberRoleInput,
	ROLE_LABELS,
	recordId,
} from "@makemyevent/core";
import { Prisma } from "@makemyevent/db";
import { revalidatePath } from "next/cache";
import type {
	TeamFormState,
	TeamResult,
} from "@/app/dashboard/[event]/overview/team-actions";
import {
	teamInviteHtml,
	teamInviteSubject,
	teamInviteText,
} from "@/app/dashboard/[event]/overview/team-invite-email";
import { displayNameOf } from "@/app/dashboard/workspaces";
import { asUser } from "@/lib/db";
import { emailConfigured, sendEmail } from "@/lib/email";
import { env } from "@/lib/env";
import { limited } from "@/lib/rate-limit";
import { sensitiveAction } from "@/lib/require-user";
import type { CurrentUser } from "@/lib/supabase/identity";
import { settingsPath } from "../load-org";

/**
 * Team members' writes, as the event team's (overview/team-actions.ts). Each
 * runs as the person signed in, under row-level security: only the owner and
 * admins change the team, and the database refuses anyone else whatever this
 * code is sent. The checks here turn refusals and bad input into words.
 */

const NOT_ALLOWED = "Only the owner and admins can change the team.";

/** What each role is told it may do, in the invitation. */
const ROLE_HINTS: Record<MemberRole, string> = {
	admin:
		"As an admin you can run everything, the team and its events included.",
	organizer: "As an organizer you can create and run its events.",
	volunteer:
		"As a volunteer you can see the guest lists and check guests in at its events.",
};

/** Overview, where the team sits under the profile. */
function teamPage(handle: string) {
	return settingsPath(handle);
}

function isRefused(error: unknown): boolean {
	// 42501: a row-level security policy said no.
	return (
		(error instanceof Prisma.PrismaClientKnownRequestError &&
			JSON.stringify(error.meta ?? {}).includes("42501")) ||
		(error instanceof Error && /row-level security|42501/.test(error.message))
	);
}

/**
 * Add member: an invitation until they sign in with that email, and an email
 * saying so. The row is the invitation; a failed email is said, and the
 * member stays added.
 */
export async function addOrgMember(
	orgId: string,
	handle: string,
	_previous: TeamFormState,
	form: FormData,
): Promise<TeamFormState> {
	const user = await sensitiveAction(teamPage(handle));
	if (!recordId.safeParse(orgId).success)
		return { field: null, message: "That organization was not found." };

	const parsed = addMemberInput.safeParse({
		email: form.get("email"),
		role: form.get("role"),
	});
	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		const key = issue?.path[0];
		return {
			field: key === "email" || key === "role" ? key : null,
			message: issue?.message ?? "Check the details.",
		};
	}
	const { email, role } = parsed.data;

	const slow = await limited("team.add", { user: user.id });
	if (slow) return { field: null, message: slow.message };

	let orgName: string;
	try {
		const outcome = await asUser(user, async (tx) => {
			const org = await tx.organization.findUnique({
				where: { id: orgId },
				select: { name: true, owner: { select: { email: true } } },
			});
			if (!org) return "missing" as const;
			if (org.owner.email === email) return "owner" as const;
			await tx.organizationMember.create({
				data: {
					organizationId: orgId,
					email,
					// Their email until they join; then the name on their account.
					displayName: email.slice(0, 100),
					role,
					invitedById: user.id,
				},
				select: { id: true },
			});
			return { name: org.name };
		});
		if (outcome === "missing")
			return { field: null, message: "That organization was not found." };
		if (outcome === "owner")
			return {
				field: "email",
				message: "That is the owner's email; they are on the team already.",
			};
		orgName = outcome.name;
	} catch (error) {
		if (
			error instanceof Prisma.PrismaClientKnownRequestError &&
			error.code === "P2002"
		)
			return {
				field: "email",
				message: "Someone with that email is on the team.",
			};
		if (isRefused(error)) return { field: null, message: NOT_ALLOWED };
		throw error;
	}

	revalidatePath(teamPage(handle));
	const unsent = await sendOrgInvite(user, email, role, orgName, handle);
	return unsent
		? {
				field: null,
				added: true,
				message: `Added. They weren't emailed: ${unsent} Share the organization's settings link with them yourself.`,
			}
		: null;
}

/** The row's role menu: one change, saved at once. */
export async function setOrgMemberRole(
	handle: string,
	memberId: string,
	role: string,
): Promise<TeamResult> {
	const user = await sensitiveAction(teamPage(handle), "self");
	const parsedRole = memberRoleInput.safeParse(role);
	if (!recordId.safeParse(memberId).success || !parsedRole.success)
		return { ok: false, message: "That change could not be made." };

	const slow = await limited("event.write", { user: user.id });
	if (slow) return { ok: false, message: slow.message };

	const { count } = await asUser(user, (tx) =>
		tx.organizationMember.updateMany({
			where: { id: memberId },
			data: { role: parsedRole.data },
		}),
	);
	if (count === 0) return { ok: false, message: NOT_ALLOWED };

	revalidatePath(teamPage(handle));
	return { ok: true };
}

/** The bin: off the team, invitation or not. */
export async function removeOrgMember(
	handle: string,
	memberId: string,
): Promise<TeamResult> {
	const user = await sensitiveAction(teamPage(handle), "self");
	if (!recordId.safeParse(memberId).success)
		return { ok: false, message: "That member was not found." };

	const slow = await limited("event.write", { user: user.id });
	if (slow) return { ok: false, message: slow.message };

	const { count } = await asUser(user, (tx) =>
		tx.organizationMember.deleteMany({ where: { id: memberId } }),
	);
	if (count === 0) return { ok: false, message: NOT_ALLOWED };

	revalidatePath(teamPage(handle));
	return { ok: true };
}

/**
 * The email telling someone they were added to the organization's team: the
 * event team's email, opening the organization's settings. Why it wasn't
 * sent, or null once it was.
 */
async function sendOrgInvite(
	user: CurrentUser,
	email: string,
	role: MemberRole,
	orgName: string,
	handle: string,
): Promise<string | null> {
	if (!emailConfigured()) return "email isn't set up on this site yet.";
	const slow = await limited("team.invite_email", { user: user.id, email });
	if (slow) return slow.message;
	const details = {
		inviterName: displayNameOf(user),
		eventTitle: orgName,
		roleLabel: ROLE_LABELS[role],
		roleHint: ROLE_HINTS[role],
		email,
		url: `${env.appUrl}${teamPage(handle)}#team`,
		cta: "Open the organization",
	};
	const result = await sendEmail({
		to: email,
		subject: teamInviteSubject(details),
		html: teamInviteHtml(details),
		text: teamInviteText(details),
		// Added again later is a new invitation, so a new key each time.
		idempotencyKey: `org-team:${handle}:${email}:${Date.now()}`,
	});
	return result.ok ? null : `${result.message.replace(/\.$/, "")}.`;
}
