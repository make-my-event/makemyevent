"use server";

import {
	addMemberInput,
	memberRoleInput,
	ROLE_LABELS,
	recordId,
} from "@makemyevent/core";
import { Prisma } from "@makemyevent/db";
import { revalidatePath } from "next/cache";
import { publicPageChangedAt } from "@/lib/public-event";
import { asUser } from "@/lib/db";
import { limited } from "@/lib/rate-limit";
import { sensitiveAction } from "@/lib/require-user";
import { eventOrgTeam } from "./org-team";
import { sendTeamInvite } from "./send-team-invite";

const RANK = { owner: 4, admin: 3, organizer: 2, volunteer: 1 } as const;

/**
 * The Team card's writes. Each runs as the person signed in, under row-level
 * security: only an event's owner and admins can change its team, and the
 * database refuses anyone else whatever this code is sent. The checks here
 * only turn those refusals, and bad input, into words.
 */

/**
 * What a form shows after a try; null before the first. `added` means it
 * worked, with something still to say (the email didn't go).
 */
export type TeamFormState = {
	field: "email" | "role" | null;
	message: string;
	added?: true;
} | null;

/** What a one-click change (role, remove) reports. */
export type TeamResult = { ok: true } | { ok: false; message: string };

const id = recordId;
const NOT_ALLOWED = "Only the owner and admins can change the team.";

function signedIn(slug: string) {
	return sensitiveAction(
		`/dashboard/${encodeURIComponent(slug)}/overview`,
		"self",
	);
}

async function refresh(slug: string) {
	revalidatePath(`/dashboard/${encodeURIComponent(slug)}/overview`);
	// Admins are named under Hosted by on the public page.
	await publicPageChangedAt(slug);
}

function isRefused(error: unknown): boolean {
	// 42501: a row-level security policy said no.
	return (
		(error instanceof Prisma.PrismaClientKnownRequestError &&
			JSON.stringify(error.meta ?? {}).includes("42501")) ||
		(error instanceof Error && /row-level security|42501/.test(error.message))
	);
}

function issueField(
	issue: { path: readonly PropertyKey[] } | undefined,
): "email" | "role" | null {
	const key = issue?.path[0];
	return key === "email" || key === "role" ? key : null;
}

/**
 * Add member: an invitation until they sign in with that email, and an email
 * telling them so. The row is the invitation; a failed email is said, and
 * the member stays added.
 */
export async function addMember(
	eventId: string,
	slug: string,
	_previous: TeamFormState,
	form: FormData,
): Promise<TeamFormState> {
	const user = await sensitiveAction(
		`/dashboard/${encodeURIComponent(slug)}/overview`,
	);
	if (!id.safeParse(eventId).success)
		return { field: null, message: "That event was not found." };

	const parsed = addMemberInput.safeParse({
		email: form.get("email"),
		role: form.get("role"),
	});
	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		return {
			field: issueField(issue),
			message: issue?.message ?? "Check the details.",
		};
	}
	const { email, role } = parsed.data;

	const slow = await limited("team.add", { user: user.id });
	if (slow) return { field: null, message: slow.message };

	let eventTitle: string;
	try {
		const outcome = await asUser(user, async (tx) => {
			const event = await tx.event.findUnique({
				where: { id: eventId },
				select: {
					title: true,
					host: { select: { email: true } },
					organization: { select: { name: true } },
				},
			});
			if (!event) return "missing" as const;
			if (event.host.email === email) return "owner" as const;
			// Already this much, or more, through the organization: adding
			// them here would change nothing. A higher role for this event
			// alone is fine.
			if (event.organization) {
				const through = (await eventOrgTeam(tx, eventId)).find(
					(person) => person.email === email,
				);
				if (through && RANK[through.role] >= RANK[role])
					return {
						via: `They're already ${ROLE_LABELS[through.role]} through ${event.organization.name}, which covers this event. Choose a higher role to give them more here.`,
					};
			}
			await tx.eventMember.create({
				data: {
					eventId,
					email,
					// Their email until they join; then the name on their account.
					displayName: email.slice(0, 100),
					role,
					invitedById: user.id,
				},
				select: { id: true },
			});
			return { title: event.title };
		});
		if (outcome === "missing")
			return { field: null, message: "That event was not found." };
		if (outcome === "owner")
			return {
				field: "email",
				message: "That is the owner's email; they are on the team already.",
			};
		if ("via" in outcome) return { field: "role", message: outcome.via };
		eventTitle = outcome.title;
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

	await refresh(slug);
	const unsent = await sendTeamInvite(user, email, role, eventTitle, slug);
	return unsent
		? {
				field: null,
				added: true,
				message: `Added. They weren't emailed: ${unsent} Share the event's dashboard link with them yourself.`,
			}
		: null;
}

const roleOnly = memberRoleInput;

/** The row's role menu: one change, saved at once. */
export async function setMemberRole(
	memberId: string,
	slug: string,
	role: string,
): Promise<TeamResult> {
	const user = await signedIn(slug);
	const parsedRole = roleOnly.safeParse(role);
	if (!id.safeParse(memberId).success || !parsedRole.success)
		return { ok: false, message: "That change could not be made." };

	const slow = await limited("event.write", { user: user.id });
	if (slow) return { ok: false, message: slow.message };

	const { count } = await asUser(user, (tx) =>
		tx.eventMember.updateMany({
			where: { id: memberId },
			data: { role: parsedRole.data },
		}),
	);
	if (count === 0) return { ok: false, message: NOT_ALLOWED };

	await refresh(slug);
	return { ok: true };
}

/** The bin: off the team, invitation or not. */
export async function removeMember(
	memberId: string,
	slug: string,
): Promise<TeamResult> {
	const user = await signedIn(slug);
	if (!id.safeParse(memberId).success)
		return { ok: false, message: "That member was not found." };

	const slow = await limited("event.write", { user: user.id });
	if (slow) return { ok: false, message: slow.message };

	const { count } = await asUser(user, (tx) =>
		tx.eventMember.deleteMany({ where: { id: memberId } }),
	);
	if (count === 0) return { ok: false, message: NOT_ALLOWED };

	await refresh(slug);
	return { ok: true };
}
