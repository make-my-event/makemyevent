/**
 * A team booking as the leader fills it in: the team's name and each other
 * member's name and email. Checked here as the database checks it
 * (app.clean_team, 20261207090000_advanced_settings), so a problem shows
 * beside its box before anything is sent.
 */

import { nameProblem } from "./person-name.ts";

export const TEAM_NAME_MAX = 60;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type TeamMember = { name: string; email: string };
export type TeamDraft = { name: string; members: TeamMember[] };

/** Where a problem is: "team-name", "member-0-name", "member-2-email". */
export type TeamProblemKey =
	| "team-name"
	| `member-${number}-name`
	| `member-${number}-email`;

export function teamProblems(
	team: TeamDraft,
	leaderEmail: string,
): Map<TeamProblemKey, string> {
	const problems = new Map<TeamProblemKey, string>();
	const name = team.name.trim();
	if (name === "") problems.set("team-name", "Give your team a name.");
	else if (name.length > TEAM_NAME_MAX)
		problems.set(
			"team-name",
			`Keep the name under ${TEAM_NAME_MAX} characters.`,
		);
	const seen = new Set([leaderEmail.trim().toLowerCase()]);
	team.members.forEach((member, i) => {
		const memberName = member.name.trim();
		const nameIssue = memberName === "" ? null : nameProblem(memberName);
		if (memberName === "")
			problems.set(`member-${i}-name`, "Enter their name.");
		else if (nameIssue) problems.set(`member-${i}-name`, nameIssue);
		const email = member.email.trim().toLowerCase();
		if (email === "") problems.set(`member-${i}-email`, "Enter their email.");
		else if (!EMAIL.test(email) || email.length > 254)
			problems.set(`member-${i}-email`, "Enter a valid email.");
		else if (seen.has(email))
			problems.set(
				`member-${i}-email`,
				email === leaderEmail.trim().toLowerCase()
					? "That's your email. Each member needs their own."
					: "Already on the team. Each member needs their own email.",
			);
		seen.add(email);
	});
	return problems;
}
