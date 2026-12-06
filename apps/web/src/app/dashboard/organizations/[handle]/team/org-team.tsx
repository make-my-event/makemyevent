"use client";

import type { MemberRole } from "@makemyevent/core";
import {
	type TeamActions,
	TeamCard,
	type TeamMember,
	type TeamWording,
} from "@/app/dashboard/[event]/overview/team-card";
import {
	addOrgMember,
	removeOrgMember,
	setOrgMemberRole,
} from "./team-actions";

const ROLE_HINTS: Record<MemberRole, string> = {
	admin:
		"Everything, the team and its events included, except deleting the organization or handing it on.",
	organizer: "Creates and runs its events. Not the team or settings.",
	volunteer: "The guest lists and check-in at its events.",
};

const WORDING: TeamWording = {
	roleHints: ROLE_HINTS,
	removeLead: (name) =>
		`${name} loses this role, and with it the organization's events, straight away. You can add them again later.`,
};

/** The event Team card, writing to the organization's team. */
export function OrgTeam({
	orgId,
	handle,
	members,
	canManage,
	twoStepHref,
}: {
	orgId: string;
	handle: string;
	members: TeamMember[];
	canManage: boolean;
	twoStepHref: string | null;
}) {
	const actions: TeamActions = {
		add: (state, form) => addOrgMember(orgId, handle, state, form),
		setRole: (memberId, role) => setOrgMemberRole(handle, memberId, role),
		remove: (memberId) => removeOrgMember(handle, memberId),
	};
	return (
		<TeamCard
			members={members}
			canManage={canManage}
			twoStepHref={twoStepHref}
			actions={actions}
			wording={WORDING}
		/>
	);
}
