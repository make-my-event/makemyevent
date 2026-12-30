"use server";

import {
	type FormField,
	readForm,
	readSubmission,
	utcToZoned,
} from "@makemyevent/core";
import { after } from "next/server";
import { sendApplicationEmail } from "@/lib/application-mail";
import { asVisitor } from "@/lib/db";
import { masterKey, readView } from "@/lib/pass-token";
import { limited } from "@/lib/rate-limit";
import { applicationView } from "@/lib/application-view";

/**
 * A rejected guest the host let apply again changes their answers and sends
 * them, from their ticket page. The signed link says whose application it
 * is; the database says whether they may (app.resubmit_registration), checks
 * the answers again, keeps the old ones in the history and sets the
 * application back to waiting. The email they applied with stays.
 */

export type ApplyAgainResult =
	| { ok: true }
	| { ok: false; message: string; problems?: Record<string, string> };

const TRY_AGAIN = "Something went wrong. Try again.";

function refused(text: string): string | null {
	if (/review: no resubmit/.test(text))
		return "This application can’t be changed any more. Reload the page to see where it stands.";
	if (/review: event closed/.test(text))
		return "This event isn’t taking applications now.";
	if (/registration: ticket not for answer/.test(text))
		return "Your ticket isn’t open for these answers. Check the answer that decides tickets.";
	if (/upload: not ready/.test(text))
		return "A file didn’t finish uploading. Remove it, add it again, then send.";
	if (/registration: bad input|answers?:/.test(text))
		return "Check your answers and try again.";
	return null;
}

export async function applyAgain(
	token: string,
	input: { answers: Record<string, unknown>; other: Record<string, string> },
): Promise<ApplyAgainResult> {
	const master = masterKey();
	const claims = master ? readView(master, token) : null;
	if (!claims)
		return {
			ok: false,
			message: "This link isn’t valid. Use the one in your email.",
		};
	if (JSON.stringify(input ?? null).length > 64 * 1024)
		return { ok: false, message: TRY_AGAIN };
	const slow = await limited("guest.resubmit", {});
	if (slow) return { ok: false, message: slow.message };

	const view = await applicationView(claims.registrationId, claims.eventId);
	if (!view?.resubmit || !view.questions)
		return {
			ok: false,
			message:
				"This application can’t be changed any more. Reload the page to see where it stands.",
		};
	const read = readForm(view.questions);
	const fields: FormField[] = read.ok ? read.fields : [];
	if (fields.length === 0) return { ok: false, message: TRY_AGAIN };

	// The email is who applied: whatever was sent for it, it stays.
	const emailField = fields.find((f) => f.core === "email");
	const answers = {
		...(input?.answers ?? {}),
		...(emailField ? { [emailField.id]: view.email } : {}),
	};
	const today = utcToZoned(new Date(), view.timeZone ?? "UTC").date;
	const submission = readSubmission(
		fields,
		{ answers, other: input?.other ?? {} },
		view.ticketId,
		today,
		view.name,
	);
	if (!submission.ok)
		return {
			ok: false,
			message: submission.message,
			problems: submission.problems,
		};

	const rows = submission.rows.map((row) => ({
		field_id: row.fieldId,
		value: row.value,
		other_text: row.otherText,
	}));
	try {
		await asVisitor(async (tx) => {
			// A file kept from before is already theirs; a new one must be ready.
			await tx.$executeRaw`SELECT app.require_form_uploads(${claims.eventId}::uuid, ${JSON.stringify(rows)}::jsonb, ${claims.registrationId}::uuid)`;
			await tx.$executeRaw`
				SELECT app.resubmit_registration(
					${claims.registrationId}::uuid, ${claims.eventId}::uuid,
					${submission.name}, ${JSON.stringify(rows)}::jsonb
				)`;
		});
	} catch (error) {
		const words = refused(error instanceof Error ? error.message : "");
		if (words) return { ok: false, message: words };
		throw error;
	}
	after(async () => {
		const event = await asVisitor((tx) =>
			tx.event.findUnique({
				where: { id: claims.eventId },
				select: {
					title: true,
					startsAt: true,
					timeZone: true,
					ticketKeyVersion: true,
				},
			}),
		).catch(() => null);
		if (!event) return;
		await sendApplicationEmail({
			event: { ...event, id: claims.eventId },
			registrationId: claims.registrationId,
			to: view.email,
			ticketName: view.ticketName,
			kind: "resubmitted",
			payLater: view.priceMinor > 0,
			idempotencyKey: `application-resubmitted:${claims.registrationId}:${Date.now()}`,
		});
	});
	return { ok: true };
}
