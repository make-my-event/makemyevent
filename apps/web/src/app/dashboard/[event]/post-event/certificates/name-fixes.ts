"use server";

import { recordId } from "@makemyevent/core";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import {
	nameFixHtml,
	nameFixSubject,
	nameFixText,
} from "@/lib/certificate-email";
import { signCertificate } from "@/lib/certificate-token";
import { asUser } from "@/lib/db";
import { emailConfigured } from "@/lib/email";
import { env } from "@/lib/env";
import { sendEventEmail } from "@/lib/event-email";
import { masterKey } from "@/lib/pass-token";
import { limited } from "@/lib/rate-limit";
import { actingUser } from "@/lib/require-user";

/**
 * The organizer's side of name fixes: approve or decline what a guest asked
 * for, or correct a name unasked. The database does the work and the
 * checks (app.decide_certificate_name, app.change_certificate_name in the
 * certificate_name_fixes migration), and writes the audit log. Only the
 * certificate changes; the guest list keeps the name they registered with.
 * The guest hears the answer by email.
 */

export type NameFixResult =
	| { ok: true; message: string }
	| { ok: false; message: string };

const REFUSED: Record<string, string> = {
	name_fix_not_found:
		"That request was not found, or you can't change this event's certificates. Reload the page.",
	name_fix_answered: "That request was already answered. Reload the page.",
	name_fix_revoked: "That certificate is revoked. Reissue it instead.",
	name_fix_bad_name:
		"Write the name as it should be printed, up to 80 characters.",
	name_fix_bad_reason: "Keep the note to 300 characters.",
	name_fix_same: "That is already the name on the certificate.",
	name_fix_waiting:
		"The guest asked for a fix of their own. Answer it under Name fixes first.",
};

function refused(error: unknown): NameFixResult {
	const text = error instanceof Error ? error.message : "";
	const code = Object.keys(REFUSED).find((key) => text.includes(key));
	if (code) return { ok: false, message: REFUSED[code] as string };
	console.error(
		JSON.stringify({ event: "certificates.name_fix_failed", error: text }),
	);
	return { ok: false, message: "That didn't save. Try again." };
}

function refresh() {
	revalidatePath("/dashboard/[event]/post-event", "page");
	revalidatePath("/dashboard/[event]/post-event/certificates", "page");
}

async function ready(ids: string[]) {
	const user = await actingUser();
	if (!ids.every((id) => recordId.safeParse(id).success))
		return {
			ok: false as const,
			message: REFUSED.name_fix_not_found as string,
		};
	const slow = await limited("event.write", { user: user.id });
	if (slow) return { ok: false as const, message: slow.message };
	return { ok: true as const, user };
}

const decision = z.object({
	approve: z.boolean(),
	note: z.string().max(300).nullable(),
});

/** Approve or decline a guest's name fix; emails them the answer. */
export async function decideCertificateName(
	eventId: string,
	fixId: string,
	raw: unknown,
): Promise<NameFixResult> {
	const check = await ready([eventId, fixId]);
	if (!check.ok) return check;
	const parsed = decision.safeParse(raw);
	if (!parsed.success)
		return { ok: false, message: REFUSED.name_fix_bad_reason as string };
	const { approve, note } = parsed.data;

	let issueId: string;
	try {
		issueId = await asUser(check.user, async (tx) => {
			const [row] = await tx.$queryRaw<{ id: string }[]>`
				SELECT app.decide_certificate_name(
					${fixId}::uuid, ${approve}, ${note}) AS id`;
			if (!row) throw new Error("name_fix_not_found");
			return row.id;
		});
	} catch (error) {
		return refused(error);
	}
	refresh();
	after(() => emailAnswer(check.user, eventId, fixId, issueId));
	return {
		ok: true,
		message: approve
			? "Approved. The certificate shows the new name at the same link, and the guest is emailed."
			: "Declined. The guest is emailed.",
	};
}

/** The organizer corrects a name unasked. No email: they may be mid-check. */
export async function changeCertificateName(
	eventId: string,
	issueId: string,
	name: unknown,
): Promise<NameFixResult> {
	const check = await ready([eventId, issueId]);
	if (!check.ok) return check;
	if (typeof name !== "string" || name.length > 200)
		return { ok: false, message: REFUSED.name_fix_bad_name as string };
	try {
		await asUser(
			check.user,
			(tx) =>
				tx.$executeRaw`SELECT app.change_certificate_name(
				${issueId}::uuid, ${name})`,
		);
	} catch (error) {
		return refused(error);
	}
	refresh();
	return {
		ok: true,
		message: "Name changed. The certificate shows it at the same link.",
	};
}

/** The answer, to the guest, after the response. A failure is logged. */
async function emailAnswer(
	user: Awaited<ReturnType<typeof actingUser>>,
	eventId: string,
	fixId: string,
	issueId: string,
): Promise<void> {
	const master = masterKey();
	if (!master || !emailConfigured()) return;
	const found = await asUser(user, (tx) =>
		tx.certificateNameFix.findFirst({
			where: { id: fixId, eventId },
			select: {
				state: true,
				newName: true,
				note: true,
				issue: {
					select: {
						name: true,
						email: true,
						certificate: {
							select: { name: true, event: { select: { title: true } } },
						},
					},
				},
			},
		}),
	);
	if (!found) return;
	const content = {
		approved: found.state === "approved",
		guestName: found.issue.name,
		askedName: found.newName,
		certificateName: found.issue.certificate.name,
		eventTitle: found.issue.certificate.event.title,
		note: found.note,
		url: `${env.appUrl}/c/${signCertificate(master, issueId)}`,
	};
	const sent = await sendEventEmail(eventId, {
		to: found.issue.email,
		subject: nameFixSubject(content),
		html: nameFixHtml(content),
		text: nameFixText(content),
		idempotencyKey: `certificate-name:${fixId}`,
		tags: { kind: "certificate_name", fix: fixId },
	});
	if (!sent.ok)
		console.error(
			JSON.stringify({
				event: "certificates.name_fix_email_failed",
				fixId,
				error: sent.message,
			}),
		);
}
