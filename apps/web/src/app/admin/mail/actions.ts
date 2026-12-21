"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { asUser } from "@/lib/db";
import { limited } from "@/lib/rate-limit";
import { sensitiveAction } from "@/lib/require-user";

const HERE = "/admin/mail";

export type MailAdminResult =
	| { ok: true; message: string }
	| { ok: false; message: string }
	| null;

const REFUSALS: Record<string, string> = {
	"not allowed": "Only a platform admin can do this.",
	"no such organization": "No organization has that handle.",
	"not verified": "It isn't verified any more.",
	"not paused": "It isn't paused any more.",
};

function refusal(error: unknown): string | null {
	const text = error instanceof Error ? error.message : String(error);
	const match = /invite mail: ([a-z ]+)/.exec(text);
	return match ? (REFUSALS[match[1] ?? ""] ?? null) : null;
}

const verifyInput = z.object({
	handle: z
		.string()
		.trim()
		.toLowerCase()
		.transform((h) => h.replace(/^@/, "").replace(/^.*\//, ""))
		.pipe(z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/)),
	limit: z
		.string()
		.trim()
		.regex(/^\d{1,6}$/)
		.transform(Number)
		.pipe(z.number().int().min(1).max(100_000)),
	note: z.string().trim().max(200),
});

/**
 * Verifies an organization for the higher weekly limit on invite emails,
 * or changes its limit or note. The database checks the admin and writes
 * the audit log.
 */
export async function verifyOrgMail(
	_previous: MailAdminResult,
	form: FormData,
): Promise<MailAdminResult> {
	const user = await sensitiveAction(HERE);
	const parsed = verifyInput.safeParse({
		handle: form.get("handle") ?? "",
		limit: form.get("limit") ?? "",
		note: form.get("note") ?? "",
	});
	if (!parsed.success) {
		const field = parsed.error.issues[0]?.path[0];
		return {
			ok: false,
			message:
				field === "limit"
					? "Enter a weekly limit from 1 to 100,000."
					: field === "note"
						? "Keep the note under 200 characters."
						: "Enter the organization's handle, as in makemyevent.org/handle.",
		};
	}
	const slow = await limited("mail.admin", { user: user.id });
	if (slow) return { ok: false, message: slow.message };
	const { handle, limit, note } = parsed.data;
	try {
		await asUser(
			user,
			(tx) => tx.$queryRaw`
				SELECT app.verify_org_mail(${handle}, ${limit}::int, ${note})`,
		);
	} catch (error) {
		const message = refusal(error);
		if (message) return { ok: false, message };
		throw error;
	}
	revalidatePath(HERE);
	return {
		ok: true,
		message: `@${handle} can send ${limit.toLocaleString("en-IN")} invite emails a week.`,
	};
}

/** Takes a verification back: the organization returns to 15 a week. */
export async function unverifyOrgMail(
	organizationId: string,
	_previous: MailAdminResult,
	_form: FormData,
): Promise<MailAdminResult> {
	const user = await sensitiveAction(HERE);
	if (!z.uuid().safeParse(organizationId).success)
		return { ok: false, message: "That organization is gone." };
	const slow = await limited("mail.admin", { user: user.id });
	if (slow) return { ok: false, message: slow.message };
	try {
		await asUser(
			user,
			(tx) => tx.$executeRaw`
				SELECT app.unverify_org_mail(${organizationId}::uuid)`,
		);
	} catch (error) {
		const message = refusal(error);
		if (message) return { ok: false, message };
		throw error;
	}
	revalidatePath(HERE);
	return { ok: true, message: "Back to 15 a week." };
}

/**
 * Lets a sender paused for bounces or spam reports send invite emails
 * again; its rates start afresh. The database checks the admin and writes
 * the audit log.
 */
export async function resumeInviteMail(
	pauseId: string,
	_previous: MailAdminResult,
	_form: FormData,
): Promise<MailAdminResult> {
	const user = await sensitiveAction(HERE);
	if (!/^\d{1,18}$/.test(pauseId))
		return { ok: false, message: "It isn't paused any more." };
	const slow = await limited("mail.admin", { user: user.id });
	if (slow) return { ok: false, message: slow.message };
	try {
		await asUser(
			user,
			(tx) => tx.$executeRaw`
				SELECT app.resume_invite_mail(${pauseId}::bigint)`,
		);
	} catch (error) {
		const message = refusal(error);
		if (message) return { ok: false, message };
		throw error;
	}
	revalidatePath(HERE);
	return { ok: true, message: "Invite emails resumed." };
}
