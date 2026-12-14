import type { Tx } from "@makemyevent/db";

/**
 * The weekly limit on ticket invite emails sent through MakeMyEvent's mail
 * (20261219130000_invite_mail_limit), as Luma limits invitations: 15 a week
 * until an organization is verified, then what the verification set (500
 * unless changed). An organization with its own mail server has none.
 */
export type InviteMail =
	| { kind: "own-server" }
	| {
			kind: "limited";
			/** Counted under an organization, not the host alone. */
			inOrg: boolean;
			verified: boolean;
			limit: number;
			left: number;
			/** Too many bounces or spam reports: none until MakeMyEvent resumes it. */
			paused: boolean;
	  };

/**
 * Paused for bounces or spam reports (20261219140000_mail_reports), as
 * Luma blocks a calendar's email for "high bounce rates or spam complaints".
 */
export const PAUSED_TEXT =
	"Invite emails are paused: too many recent ones bounced or were marked as spam. Share links and access codes still work. Ask us to look into it.";

export async function inviteMailOf(
	tx: Tx,
	eventId: string,
): Promise<InviteMail> {
	const [row] = await tx.$queryRaw<
		{
			own_server: boolean;
			verified: boolean;
			in_org: boolean;
			weekly_limit: number;
			used: number;
			paused: boolean;
		}[]
	>`SELECT * FROM app.invite_mail_allowance(${eventId}::uuid)`;
	if (!row || row.own_server) return { kind: "own-server" };
	return {
		kind: "limited",
		inOrg: row.in_org,
		verified: row.verified,
		limit: row.weekly_limit,
		left: Math.max(row.weekly_limit - row.used, 0),
		paused: row.paused,
	};
}

const people = (n: number) => (n === 1 ? "1 person" : `${n} people`);

/** The line under the emails box: what's left, and how to get more. */
export function allowanceText(mail: InviteMail): string | null {
	if (mail.kind === "own-server") return null;
	if (mail.paused) return PAUSED_TEXT;
	const left =
		mail.left === 0
			? "No invite emails left this week."
			: `You can email ${people(mail.left)} more this week.`;
	if (mail.verified)
		return `${left} Your organization can send ${mail.limit} a week.`;
	if (mail.inOrg)
		return `${left} Invites sent through MakeMyEvent are limited to ${mail.limit} a week until your organization is verified. To send more, ask us to verify it, or use your own mail server in your organization's Email settings.`;
	return `${left} Events you host yourself can send ${mail.limit} invite emails a week. Host it under an organization to ask for more.`;
}

/** Refused over the limit: how many were asked for, and what's left. */
export function overLimitText(mail: InviteMail, asked: number): string {
	if (mail.kind === "own-server") return "Try again.";
	const head =
		mail.left === 0
			? `This week's invite emails are used up (${mail.limit} a week).`
			: `You can email ${people(mail.left)} more this week, not ${asked}.`;
	if (mail.verified) return head;
	return mail.inOrg
		? `${head} Ask us through the Contact page to verify your organization, or use your own mail server.`
		: `${head} Host the event under an organization to ask for more.`;
}
