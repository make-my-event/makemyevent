"use server";

import {
	canChangeKind,
	checkForm,
	type FormProblem,
	isFieldKind,
	QUESTION_IMPORT,
	questionValues,
	recordId,
} from "@makemyevent/core";
import { Prisma } from "@makemyevent/db";
import { revalidatePath } from "next/cache";
import { publicPageChanged } from "@/lib/public-event";
import { asUser } from "@/lib/db";
import { fetchSheet } from "@/lib/google-sheet";
import { limited } from "@/lib/rate-limit";
import { actingUser } from "@/lib/require-user";

export type SaveFormResult =
	| { ok: true; version: string }
	| {
			ok: false;
			reason: "invalid" | "conflict" | "denied" | "slow";
			message: string;
			problem?: FormProblem;
	  };

const DENIED: SaveFormResult = {
	ok: false,
	reason: "denied",
	message:
		"You can’t change this form. Ask the event’s owner or an admin for the Organizer role.",
};

const CONFLICT: SaveFormResult = {
	ok: false,
	reason: "conflict",
	message:
		"Someone else saved this form since you opened it. Reload to see their changes; yours are not saved.",
};

/** Ends the transaction without writing anything, carrying why. */
class Refused extends Error {
	constructor(readonly result: SaveFormResult) {
		super(result.ok ? "" : result.message);
	}
}

/**
 * Saves the registration form, whole, in one transaction, as the person
 * signed in (row-level security lets the owner, admins and organizers
 * write; anyone else changes nothing).
 *
 * `version` is the form's version the draft was made from. It is raised by
 * one here, only if it is still that version, before anything else is
 * written: a draft made from an older form is refused, never merged over
 * someone else's save.
 *
 * Then the whole form is checked as one (checkForm), with this event's
 * tickets for "Show if ticket is…". Name and email keep their own rows,
 * never deleted, never swapped. Fields missing from the draft leave the
 * form: archived with their answers if guests answered them, deleted if
 * not. The rest are written in the draft's order.
 */
export async function saveForm(
	eventId: string,
	version: string,
	input: unknown,
): Promise<SaveFormResult> {
	const user = await actingUser();
	if (!recordId.safeParse(eventId).success || !/^\d{1,18}$/.test(version))
		return DENIED;

	const slow = await limited("event.write", { user: user.id });
	if (slow) return { ok: false, reason: "slow", message: slow.message };
	const from = BigInt(version);

	try {
		const next = await asUser(user, async (tx) => {
			const { count } = await tx.event.updateMany({
				where: { id: eventId, formVersion: from },
				data: { formVersion: { increment: 1 } },
			});
			if (count === 0) {
				// Not theirs to change, or changed since: whoever can read it
				// sees which.
				const event = await tx.event.findUnique({
					where: { id: eventId },
					select: { formVersion: true },
				});
				throw new Refused(
					event && event.formVersion !== from ? CONFLICT : DENIED,
				);
			}

			const tickets = await tx.ticketType.findMany({
				where: { eventId },
				select: {
					id: true,
					name: true,
					showIfFieldId: true,
					showIfValues: true,
				},
			});
			const check = checkForm(input, { tickets });
			if (!check.ok)
				throw new Refused({
					ok: false,
					reason: "invalid",
					message: check.problem.message,
					problem: check.problem,
				});
			// The question tickets are shown by stays as they need it (the
			// database refuses too: 20270101090000_ticket_presentation).
			const asked = await tx.formField.findMany({
				where: {
					eventId,
					id: {
						in: tickets.flatMap((t) =>
							t.showIfFieldId ? [t.showIfFieldId] : [],
						),
					},
				},
				select: { id: true, kind: true, label: true },
			});
			for (const before of asked) {
				const users = tickets.filter((t) => t.showIfFieldId === before.id);
				const names = users.map((t) => t.name || "Untitled").join(", ");
				const lead = `${users.length === 1 ? "The ticket" : "The tickets"} ${names} ${users.length === 1 ? "is" : "are"} shown by the answer to “${before.label}”`;
				const after = check.fields.find((f) => f.id === before.id);
				if (!after)
					throw new Refused({
						ok: false,
						reason: "invalid",
						message: `${lead}, so it can’t leave the form. Turn off “Only for some answers” on ${users.length === 1 ? "that ticket" : "those tickets"} in Tickets first.`,
					});
				const allowed = new Set(questionValues(after));
				const area =
					after.kind !== before.kind
						? "kind"
						: after.showIf
							? "showIf"
							: users.some((t) => t.showIfValues.some((v) => !allowed.has(v)))
								? "options"
								: null;
				if (area)
					throw new Refused({
						ok: false,
						reason: "invalid",
						message: `${lead}. Keep its type and answers, with no “Show if”, or change the ticket in Tickets first.`,
						problem: {
							fieldId: after.id,
							area,
							message:
								area === "kind"
									? "Tickets are shown by this answer, so its type stays."
									: area === "showIf"
										? "Tickets are shown by this answer, so every guest is asked it."
										: "A ticket is shown by an answer you removed. Put it back, or change the ticket first.",
						},
					});
			}

			const existing = await tx.formField.findMany({
				where: { eventId, archivedAt: null },
				select: { id: true, core: true, kind: true },
			});
			// Fields guests have answered: archived rather than deleted, and
			// changed only to a kind their answers still make sense in.
			const answered = new Set(
				(
					await tx.registrationAnswer.findMany({
						where: { fieldId: { in: existing.map((row) => row.id) } },
						distinct: ["fieldId"],
						select: { fieldId: true },
					})
				).map((row) => row.fieldId),
			);
			const kinds = new Map(existing.map((row) => [row.id, row.kind]));
			const kept = new Map(existing.map((row) => [row.id, row.core]));
			// Name and email: the same rows, still name and email. Nothing
			// else may claim to be either, or take their rows.
			for (const field of check.fields) {
				const core = kept.get(field.id);
				if (core !== undefined && (core ?? null) !== field.core)
					throw new Refused(CONFLICT);
				if (core === undefined && field.core !== null)
					throw new Refused(CONFLICT);
			}

			const ids = new Set(check.fields.map((field) => field.id));
			const gone = existing
				.filter((row) => !ids.has(row.id))
				.map((row) => row.id);
			if (existing.some((row) => row.core && !ids.has(row.id)))
				throw new Refused(CONFLICT);
			for (const field of check.fields) {
				const before = kinds.get(field.id);
				if (
					before !== undefined &&
					isFieldKind(before) &&
					!canChangeKind(
						{ kind: before, core: field.core },
						field.kind,
						answered.has(field.id),
					)
				)
					throw new Refused({
						ok: false,
						reason: "invalid",
						message: `Guests have answered ${field.label}, so it can only change to a similar type.`,
						problem: {
							fieldId: field.id,
							area: "kind",
							message:
								"Guests have answered this, so it can only change to a similar type.",
						},
					});
			}
			// Off the form either way. Answered ones keep their answers,
			// archived; the rest go.
			const archive = gone.filter((id) => answered.has(id));
			const remove = gone.filter((id) => !answered.has(id));
			if (archive.length > 0)
				await tx.formField.updateMany({
					where: { id: { in: archive }, eventId },
					data: { archivedAt: new Date(), position: null },
				});
			if (remove.length > 0)
				await tx.formField.deleteMany({
					where: { id: { in: remove }, eventId },
				});

			for (const [position, field] of check.fields.entries()) {
				const data = {
					kind: field.kind,
					label: field.label,
					placeholder: field.placeholder,
					help: field.help,
					required: field.required,
					position,
					settings: field.settings as Prisma.InputJsonValue,
					showIf:
						field.showIf === null
							? Prisma.DbNull
							: (field.showIf as unknown as Prisma.InputJsonValue),
				};
				if (kept.has(field.id))
					await tx.formField.update({ where: { id: field.id }, data });
				else
					await tx.formField.create({
						data: { id: field.id, eventId, ...data },
					});
			}
			return (from + 1n).toString();
		});

		revalidatePath("/dashboard/[event]/form-builder", "page");
		publicPageChanged(eventId);
		return { ok: true, version: next };
	} catch (error) {
		if (error instanceof Refused) return error.result;
		// A question tickets are shown by, changed by someone else meanwhile.
		if (
			error instanceof Error &&
			/form: question used by a ticket|ticket_types_show_if_field_id_fkey/.test(
				error.message,
			)
		)
			return {
				ok: false,
				reason: "invalid",
				message:
					"A ticket is shown by the answer to one of these questions, so it has to stay on the form as it is. Change the ticket in Tickets first.",
			};
		// The database's rule for paid tickets (paid_checkout migration).
		if (
			error instanceof Error &&
			/paid ticket needs a phone question/.test(error.message)
		)
			return {
				ok: false,
				reason: "invalid",
				message:
					"This event has a paid ticket, so the form needs a required phone question that every guest sees: the payment gateway asks for a mobile number. Keep one, or make the tickets free first.",
			};
		// A new field's id already taken (by another event's field): only a
		// forged draft does that.
		if (
			error instanceof Prisma.PrismaClientKnownRequestError &&
			error.code === "P2002"
		)
			return CONFLICT;
		throw error;
	}
}

export type SheetTextResult =
	| { ok: true; text: string }
	| { ok: false; message: string };

/**
 * Form Builder → Import questions, from a Google Sheet: the sheet's text,
 * read in the browser like a pasted list. Only for someone who can see the
 * event, and only Google's own export (fetchSheet), so the server fetches
 * nothing else whatever link is sent.
 */
export async function readQuestionSheet(
	eventId: string,
	link: unknown,
): Promise<SheetTextResult> {
	const user = await actingUser();
	if (!recordId.safeParse(eventId).success || typeof link !== "string")
		return { ok: false, message: "Paste a Google Sheets link." };
	const slow = await limited("form.import_sheet", { user: user.id });
	if (slow) return { ok: false, message: slow.message };
	const event = await asUser(user, (tx) =>
		tx.event.findUnique({ where: { id: eventId }, select: { id: true } }),
	);
	if (!event)
		return {
			ok: false,
			message:
				"You can’t change this form. Ask the event’s owner or an admin for the Organizer role.",
		};
	return fetchSheet(link.slice(0, 2000), QUESTION_IMPORT.text);
}
