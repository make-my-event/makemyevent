import "server-only";
import { type MemberRole, ROLE_LABELS } from "@makemyevent/core";
import { emailConfigured, sendEmail } from "@/lib/email";
import { env } from "@/lib/env";
import { limited } from "@/lib/rate-limit";
import type { CurrentUser } from "@/lib/supabase/identity";
import { displayNameOf } from "../../workspaces";
import {
	teamInviteHtml,
	teamInviteSubject,
	teamInviteText,
} from "./team-invite-email";

/** What each role is told it may do, in the invitation. */
const ROLE_HINTS: Record<MemberRole, string> = {
	admin: "As an admin you can run everything, the team included.",
	organizer: "As an organizer you can edit the event page, tickets and guests.",
	volunteer: "As a volunteer you can see the guest list and check guests in.",
};

/**
 * The email telling someone they were added to an event's team, from Add
 * member and from Duplicate. Why it wasn't sent, or null once it was.
 */
export async function sendTeamInvite(
	user: CurrentUser,
	email: string,
	role: MemberRole,
	eventTitle: string,
	slug: string,
): Promise<string | null> {
	if (!emailConfigured()) return "email isn't set up on this site yet.";
	const slow = await limited("team.invite_email", { user: user.id, email });
	if (slow) return slow.message;
	const details = {
		inviterName: displayNameOf(user),
		eventTitle,
		roleLabel: ROLE_LABELS[role],
		roleHint: ROLE_HINTS[role],
		email,
		url: `${env.appUrl}/dashboard/${encodeURIComponent(slug)}/overview`,
	};
	const result = await sendEmail({
		to: email,
		subject: teamInviteSubject(details),
		html: teamInviteHtml(details),
		text: teamInviteText(details),
		// Added again later is a new invitation, so a new key each time.
		idempotencyKey: `team:${slug}:${email}:${Date.now()}`,
	});
	return result.ok ? null : `${result.message.replace(/\.$/, "")}.`;
}
