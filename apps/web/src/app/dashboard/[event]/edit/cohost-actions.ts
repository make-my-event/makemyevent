"use server";

import { orgHandle, recordId } from "@makemyevent/core";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { displayNameOf } from "@/app/dashboard/workspaces";
import { asUser } from "@/lib/db";
import { emailConfigured, sendEmail } from "@/lib/email";
import { env } from "@/lib/env";
import { publicPageChangedAt } from "@/lib/public-event";
import { publicOrgChanged } from "@/lib/public-org";
import { limited } from "@/lib/rate-limit";
import { requireUser, sensitiveAction } from "@/lib/require-user";
import { imageUrl } from "@/lib/storage";
import {
	cohostInviteHtml,
	cohostInviteSubject,
	cohostInviteText,
} from "./cohost-invite-email";

/**
 * The Co-hosts card's writes. Each calls a database function that checks,
 * as the person signed in, that they are the event's owner or an admin;
 * the table takes no other writes. The code here only turns refusals and
 * bad input into words.
 */

export type CohostOrg = { handle: string; name: string; logo: string | null };
export type CohostResult =
	| { ok: true; notice?: string }
	| { ok: false; message: string };

const handleInput = orgHandle;
const queryInput = z.string().trim().min(2).max(60);

const editPath = (slug: string) =>
	`/dashboard/${encodeURIComponent(slug)}/edit`;

/** P0001 reasons from app.*_cohost, in words. */
const REASONS: Record<string, string> = {
	"not allowed": "Only the event’s owner and admins can change its co-hosts.",
	"no such organization": "That organization wasn’t found.",
	"already the host": "That organization already hosts this event.",
	"already invited": "That organization is already invited.",
	"too many": "An event can have up to 10 co-hosts, invitations included.",
};

function reasonOf(error: unknown): string | null {
	const text = error instanceof Error ? error.message : "";
	const found = /cohost: ([a-z ]+)/.exec(text);
	return found?.[1] ? (REASONS[found[1]] ?? null) : null;
}

/** Organizations to invite, as the host types: by name or address. */
export async function findCohostOrgs(
	eventId: string,
	slug: string,
	query: string,
): Promise<CohostOrg[]> {
	const user = await requireUser(editPath(slug), "self");
	const q = queryInput.safeParse(query);
	if (!recordId.safeParse(eventId).success || !q.success) return [];
	if (await limited("cohost.search", { user: user.id })) return [];
	const rows = await asUser(
		user,
		(tx) =>
			tx.$queryRaw<
				{ handle: string; name: string; logo_path: string | null }[]
			>`
			SELECT handle, name, logo_path
			FROM app.find_cohost_orgs(${eventId}::uuid, ${q.data})
		`,
	);
	return rows.map((row) => ({
		handle: row.handle,
		name: row.name,
		logo: row.logo_path ? imageUrl(`${row.logo_path}-256.webp`) : null,
	}));
}

/**
 * Invites an organization, then emails its owner and admins. The row is the
 * invitation: a failed email is said, and the invitation stays.
 */
export async function inviteCohost(
	eventId: string,
	slug: string,
	handle: string,
): Promise<CohostResult> {
	const user = await sensitiveAction(editPath(slug), "self");
	const parsed = handleInput.safeParse(handle);
	if (!recordId.safeParse(eventId).success || !parsed.success)
		return { ok: false, message: REASONS["no such organization"] ?? "" };

	const slow = await limited("cohost.invite", { user: user.id });
	if (slow) return { ok: false, message: slow.message };

	let mail: {
		email: string;
		org_name: string;
		org_handle: string;
		event_title: string;
	}[];
	try {
		mail = await asUser(user, async (tx) => {
			const [row] = await tx.$queryRaw<{ id: string }[]>`
				SELECT app.invite_cohost(${eventId}::uuid, ${parsed.data}) AS id
			`;
			if (!row) return [];
			return tx.$queryRaw`
				SELECT email, org_name, org_handle, event_title
				FROM app.cohost_invite_mail(${row.id}::uuid)
			`;
		});
	} catch (error) {
		const reason = reasonOf(error);
		if (reason) return { ok: false, message: reason };
		throw error;
	}
	revalidatePath(editPath(slug));

	const first = mail[0];
	if (!first) return { ok: true };
	const unsent = await sendInvites(
		user,
		mail.map((m) => m.email),
		{
			inviterName: displayNameOf(user),
			eventTitle: first.event_title,
			orgName: first.org_name,
			url: `${env.appUrl}/dashboard/organizations/${encodeURIComponent(first.org_handle)}`,
		},
	);
	return unsent
		? { ok: true, notice: `Invited, but the email wasn’t sent: ${unsent}` }
		: { ok: true };
}

/** Why the emails didn't go, or null once they did. */
async function sendInvites(
	user: Awaited<ReturnType<typeof requireUser>>,
	to: string[],
	details: Parameters<typeof cohostInviteHtml>[0],
): Promise<string | null> {
	if (!emailConfigured()) return "email isn’t set up on this site yet.";
	let failed: string | null = null;
	for (const email of to) {
		const result = await sendEmail({
			to: email,
			subject: cohostInviteSubject(details),
			html: cohostInviteHtml(details),
			text: cohostInviteText(details),
			// Invited again later is a new invitation, so a new key each time.
			idempotencyKey: `cohost:${user.id}:${email}:${Date.now()}`,
		});
		if (!result.ok) failed = `${result.message.replace(/\.$/, "")}.`;
	}
	return failed;
}

/** Takes an organization off the event, invited or accepted. */
export async function removeCohost(
	slug: string,
	rowId: string,
	org: string,
): Promise<CohostResult> {
	const user = await sensitiveAction(editPath(slug), "self");
	if (!recordId.safeParse(rowId).success)
		return { ok: false, message: "That co-host wasn’t found." };
	const slow = await limited("event.write", { user: user.id });
	if (slow) return { ok: false, message: slow.message };
	try {
		await asUser(
			user,
			(tx) => tx.$executeRaw`SELECT app.remove_cohost(${rowId}::uuid)`,
		);
	} catch (error) {
		const reason = reasonOf(error);
		if (reason) return { ok: false, message: reason };
		throw error;
	}
	revalidatePath(editPath(slug));
	await publicPageChangedAt(slug);
	const handle = handleInput.safeParse(org);
	if (handle.success) publicOrgChanged(handle.data);
	return { ok: true };
}
