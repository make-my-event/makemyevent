import { MEMBER_ROLES, type MemberRole, managesTeam } from "@makemyevent/core";
import type { Metadata } from "next";
import type { TeamMember } from "@/app/dashboard/[event]/overview/team-card";
import { asUser } from "@/lib/db";
import { twoStepFirst } from "@/lib/require-user";
import { orgSettings, settingsPath } from "../load-org";
import styles from "../settings.module.css";
import { OrgTeam } from "./org-team";

type Props = { params: Promise<{ handle: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
	const { org } = await orgSettings((await params).handle);
	return {
		title: `Team members · ${org.name}`,
		robots: { index: false, follow: false },
	};
}

function isMemberRole(role: string): role is MemberRole {
	return (MEMBER_ROLES as readonly string[]).includes(role);
}

const RANK = { owner: 0, admin: 1, organizer: 2, volunteer: 3 } as const;
const YOU_ARE = {
	owner: "the owner",
	admin: "an admin",
	organizer: "an organizer",
	volunteer: "a volunteer",
} as const;

/**
 * Team members: who runs the organization with its owner, and in what role.
 * A role here reaches every event the organization hosts. The owner and
 * admins add, change and remove; the rest of the team sees the list.
 */
export default async function TeamSettingsPage({ params }: Props) {
	const { handle } = await params;
	const { user, org, role } = await orgSettings(handle);

	const { owner, rows } = await asUser(user, async (tx) => ({
		owner: await tx.user.findUnique({
			where: { id: org.ownerUserId },
			select: { displayName: true, email: true },
		}),
		rows: await tx.organizationMember.findMany({
			where: { organizationId: org.id },
			select: {
				id: true,
				email: true,
				displayName: true,
				role: true,
				userId: true,
			},
		}),
	}));

	const members: TeamMember[] = [
		{
			id: null,
			name: owner?.displayName ?? "Owner",
			email: owner?.email ?? "",
			role: "owner" as const,
			joined: true,
			you: org.ownerUserId === user.id,
		},
		...rows
			.flatMap((row): TeamMember[] =>
				isMemberRole(row.role)
					? [
							{
								id: row.id,
								name: row.displayName,
								email: row.email,
								role: row.role,
								joined: row.userId !== null,
								you: row.userId === user.id,
							},
						]
					: [],
			)
			.sort(
				(a, b) => RANK[a.role] - RANK[b.role] || a.name.localeCompare(b.name),
			),
	];

	const canManage = managesTeam(role);

	return (
		<div className={styles.profile}>
			<div className={styles.headText}>
				<h2 className={styles.sectionTitle}>Team members</h2>
				<p className={styles.lead}>
					A role here reaches every event {org.name} hosts. You're{" "}
					{YOU_ARE[role]}.
				</p>
			</div>
			<OrgTeam
				orgId={org.id}
				handle={org.handle}
				members={members}
				canManage={canManage}
				twoStepHref={
					canManage ? twoStepFirst(user, settingsPath(handle, "team")) : null
				}
			/>
		</div>
	);
}
