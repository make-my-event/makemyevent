"use server";

import { revalidatePath } from "next/cache";
import { readCertificate } from "@/lib/certificate-token";
import { asUser, asVisitor } from "@/lib/db";
import { masterKey } from "@/lib/pass-token";
import { limited } from "@/lib/rate-limit";
import { getCurrentUser } from "@/lib/supabase/identity";

/**
 * The guest opened their certificate: the organizer's report shows it as
 * viewed. Asked by the page once it has loaded in a browser, so a mail
 * scanner fetching the link doesn't count; the database skips the event's
 * own team (app.certificate_seen).
 */
export async function noteCertificateView(token: string): Promise<void> {
	const master = masterKey();
	const issueId =
		master && typeof token === "string" ? readCertificate(master, token) : null;
	if (!issueId) return;
	if (await limited("certificate.view", {})) return;
	const user = await getCurrentUser();
	const work = (tx: Parameters<Parameters<typeof asVisitor>[0]>[0]) =>
		tx.$executeRaw`SELECT app.certificate_seen(${issueId}::uuid)`;
	await (user ? asUser(user, work) : asVisitor(work)).catch(() => undefined);
}

export type AskNameResult =
	| { ok: true; auto: boolean; message: string }
	| { ok: false; message: string };

const ASK_REFUSED: Record<string, string> = {
	name_fix_not_yours:
		"Only the person this certificate was sent to can ask. Sign in with the email it went to.",
	name_fix_revoked: "This certificate was revoked, so its name can't change.",
	name_fix_bad_name:
		"Write your name as it should be printed, up to 80 characters.",
	name_fix_bad_reason: "Keep the note to 300 characters, on one line.",
	name_fix_same: "That is already the name on your certificate.",
	name_fix_waiting: "You already asked. The organizer will answer by email.",
	name_fix_too_many:
		"You've asked five times. Reply to the certificate email to reach the organizer.",
};

/**
 * The guest asks for the name on their certificate to be corrected. The
 * database checks they are the one it was sent to and decides whether it is
 * a small typo it can fix at once (app.ask_certificate_name).
 */
export async function askCertificateName(
	token: string,
	name: unknown,
	reason: unknown,
): Promise<AskNameResult> {
	const master = masterKey();
	const issueId =
		master && typeof token === "string" ? readCertificate(master, token) : null;
	if (!issueId)
		return {
			ok: false,
			message: "This link isn't valid. Open it from your email again.",
		};
	const user = await getCurrentUser();
	if (!user)
		return { ok: false, message: ASK_REFUSED.name_fix_not_yours as string };
	if (typeof name !== "string" || name.length > 200)
		return { ok: false, message: ASK_REFUSED.name_fix_bad_name as string };
	if (reason !== null && (typeof reason !== "string" || reason.length > 300))
		return { ok: false, message: ASK_REFUSED.name_fix_bad_reason as string };
	const slow = await limited("certificates.name_ask", { user: user.id });
	if (slow) return { ok: false, message: slow.message };

	let state: string;
	try {
		state = await asUser(user, async (tx) => {
			const [row] = await tx.$queryRaw<{ state: string }[]>`
				SELECT app.ask_certificate_name(
					${issueId}::uuid, ${name}, ${reason}) AS state`;
			return row?.state ?? "";
		});
	} catch (error) {
		const text = error instanceof Error ? error.message : "";
		const code = Object.keys(ASK_REFUSED).find((key) => text.includes(key));
		if (code) return { ok: false, message: ASK_REFUSED[code] as string };
		console.error(
			JSON.stringify({ event: "certificates.name_ask_failed", error: text }),
		);
		return { ok: false, message: "That didn't send. Try again." };
	}
	revalidatePath(`/c/${token}`);
	return state === "auto"
		? {
				ok: true,
				auto: true,
				message:
					"Fixed. Your certificate shows the new name, at the same link.",
			}
		: {
				ok: true,
				auto: false,
				message: "Sent to the organizer. They'll answer by email.",
			};
}
