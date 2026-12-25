"use server";

import {
	certificateDesign,
	certificateName,
	type CertificateRules,
	certificateRules,
	certImagePaths,
	defaultCertificateRules,
	recordId,
} from "@makemyevent/core";
import { Prisma, type Tx } from "@makemyevent/db";
import { revalidatePath } from "next/cache";
import { type AudienceGuest, audience } from "@/lib/certificate-audience";
import { CERT_DESIGN_SELECT, designOf } from "@/lib/certificates";
import { asUser } from "@/lib/db";
import { limited } from "@/lib/rate-limit";
import { actingUser } from "@/lib/require-user";
import { removeImages } from "@/lib/storage";

/**
 * An event's certificates, as the person signed in, under row-level
 * security: those who manage the event. The core schemas check each write
 * whole first; the database holds the outline again (certificates
 * migration).
 *
 * Pictures were stored by the media route before a design is saved; each
 * must be in this event's folder. Those no certificate uses any more, once a
 * design is saved over them or a certificate is deleted, are removed last: a
 * failure there leaves only an unused file behind.
 */

export type CertificateResult =
	| { ok: true; id: string }
	| { ok: false; message: string };

const NOT_ALLOWED =
	"You can't change this event's certificates. Ask its owner or an admin for the Organizer role.";
const NOT_FOUND = "That certificate was not found. Reload the page.";
const NOT_READ =
	"That certificate could not be saved. Reload the page and try again.";
const TAKEN = "Another certificate of this event has that name.";

function refresh() {
	revalidatePath("/dashboard/[event]/post-event", "page");
	revalidatePath("/dashboard/[event]/post-event/certificates", "page");
	revalidatePath(
		"/dashboard/[event]/post-event/certificates/[certificate]/design",
		"page",
	);
}

function failure(error: unknown): CertificateResult | null {
	const text = error instanceof Error ? error.message : "";
	if (/row-level security|permission denied/.test(text))
		return { ok: false, message: NOT_ALLOWED };
	if (
		(error instanceof Prisma.PrismaClientKnownRequestError &&
			error.code === "P2002") ||
		/certificates_event_name_key/.test(text)
	)
		return { ok: false, message: TAKEN };
	if (/certificates_/.test(text)) return { ok: false, message: NOT_READ };
	return null;
}

/** Signed in, ids that read as ids, and not too fast. */
async function ready(ids: string[]) {
	const user = await actingUser();
	if (!ids.every((id) => recordId.safeParse(id).success))
		return { ok: false as const, message: NOT_FOUND };
	const slow = await limited("event.write", { user: user.id });
	if (slow) return { ok: false as const, message: slow.message };
	return { ok: true as const, user };
}

/** Of the pictures named before, those no certificate of the event uses now. */
async function unused(
	tx: Tx,
	eventId: string,
	before: string[],
): Promise<string[]> {
	const named = new Set(before);
	if (named.size === 0) return [];
	const rows = await tx.certificate.findMany({
		where: { eventId },
		select: CERT_DESIGN_SELECT,
	});
	for (const row of rows)
		for (const path of certImagePaths(designOf(row))) named.delete(path);
	if (named.size === 0) return [];
	// Issued certificates keep the design they were issued with, pictures
	// and all, so a picture one of them shows stays.
	const kept = await tx.$queryRaw<{ path: string }[]>`
		SELECT DISTINCT x.path
		FROM certificate_issues i,
			LATERAL (
				SELECT i.design #>> '{image,path}' AS path
				UNION ALL
				SELECT l ->> 'path' FROM jsonb_array_elements(i.design -> 'layers') l
				WHERE l ->> 'kind' = 'picture') x
		WHERE i.event_id = ${eventId}::uuid
			AND x.path = ANY(${[...named]}::text[])`;
	for (const row of kept) named.delete(row.path);
	return [...named];
}

async function sweep(paths: string[]): Promise<void> {
	await removeImages(paths).catch(() => {});
}

/** A new certificate, named; everyone who checked in gets it to start. */
export async function createCertificate(
	eventId: string,
	rawName: string,
): Promise<CertificateResult> {
	const check = await ready([eventId]);
	if (!check.ok) return check;
	const name = certificateName.safeParse(rawName);
	if (!name.success)
		return {
			ok: false,
			message: name.error.issues[0]?.message ?? "Name the certificate.",
		};
	const rules = defaultCertificateRules();
	try {
		const row = await asUser(check.user, (tx) =>
			tx.certificate.create({
				data: {
					eventId,
					name: name.data,
					match: rules.match,
					rules: rules.rules as Prisma.InputJsonValue,
				},
				select: { id: true },
			}),
		);
		refresh();
		return { ok: true, id: row.id };
	} catch (error) {
		const result = failure(error);
		if (result) return result;
		throw error;
	}
}

export async function renameCertificate(
	eventId: string,
	id: string,
	rawName: string,
): Promise<CertificateResult> {
	const check = await ready([eventId, id]);
	if (!check.ok) return check;
	const name = certificateName.safeParse(rawName);
	if (!name.success)
		return {
			ok: false,
			message: name.error.issues[0]?.message ?? "Name the certificate.",
		};
	try {
		const { count } = await asUser(check.user, (tx) =>
			tx.certificate.updateMany({
				where: { id, eventId },
				data: { name: name.data },
			}),
		);
		if (count === 0) return { ok: false, message: NOT_FOUND };
		refresh();
		return { ok: true, id };
	} catch (error) {
		const result = failure(error);
		if (result) return result;
		throw error;
	}
}

/** Gone with its design and rules. Nothing is sent yet, so no guest loses one. */
export async function deleteCertificate(
	eventId: string,
	id: string,
): Promise<CertificateResult> {
	const check = await ready([eventId, id]);
	if (!check.ok) return check;
	try {
		const gone = await asUser(check.user, async (tx) => {
			const row = await tx.certificate.findFirst({
				where: { id, eventId },
				select: CERT_DESIGN_SELECT,
			});
			if (!row) return null;
			const sent = await tx.certificateIssue.count({
				where: { certificateId: id, isTest: false },
			});
			if (sent > 0) return "sent" as const;
			const { count } = await tx.certificate.deleteMany({
				where: { id, eventId },
			});
			if (count === 0) return null;
			return unused(tx, eventId, certImagePaths(designOf(row)));
		});
		if (!gone) return { ok: false, message: NOT_FOUND };
		if (gone === "sent")
			return {
				ok: false,
				message:
					"This certificate was sent, so it stays: guests' links keep working. Revoke any that shouldn't stand.",
			};
		await sweep(gone);
		refresh();
		return { ok: true, id };
	} catch (error) {
		const result = failure(error);
		if (result) return result;
		throw error;
	}
}

/** A certificate's design, saved whole. */
export async function saveCertificateDesign(
	eventId: string,
	id: string,
	raw: unknown,
): Promise<CertificateResult> {
	const check = await ready([eventId, id]);
	if (!check.ok) return check;
	const parsed = certificateDesign.safeParse(raw);
	if (!parsed.success)
		return { ok: false, message: parsed.error.issues[0]?.message ?? NOT_READ };
	const design = parsed.data;
	if (!certImagePaths(design).every((p) => p.startsWith(`events/${eventId}/`)))
		return { ok: false, message: NOT_READ };
	try {
		const gone = await asUser(check.user, async (tx) => {
			const before = await tx.certificate.findFirst({
				where: { id, eventId },
				select: CERT_DESIGN_SELECT,
			});
			if (!before) return null;
			await tx.certificate.update({
				where: { id },
				data: {
					imagePath: design.image?.path ?? null,
					imageWidth: design.image?.width ?? null,
					imageHeight: design.image?.height ?? null,
					layers: design.layers as Prisma.InputJsonValue,
				},
			});
			return unused(tx, eventId, certImagePaths(designOf(before)));
		});
		if (!gone) return { ok: false, message: NOT_FOUND };
		await sweep(gone);
		refresh();
		return { ok: true, id };
	} catch (error) {
		const result = failure(error);
		if (result) return result;
		throw error;
	}
}

// ---- Who gets it ------------------------------------------------------------

/** Rules as sent, tidied: each list without repeats. */
function tidyRules(raw: unknown): CertificateRules | null {
	const parsed = certificateRules.safeParse(raw);
	if (!parsed.success) return null;
	const unique = <T>(list: T[]) => [...new Set(list)];
	return {
		match: parsed.data.match,
		rules: parsed.data.rules.map((rule) =>
			rule.type === "ticket"
				? { ...rule, ticketIds: unique(rule.ticketIds) }
				: rule.type === "answer"
					? { ...rule, values: unique(rule.values) }
					: rule.type === "picked"
						? { ...rule, registrationIds: unique(rule.registrationIds) }
						: rule,
		),
	};
}

const RULES_NOT_READ =
	"Those rules could not be read. Check each one is filled in, then try again.";

export async function saveCertificateRules(
	eventId: string,
	id: string,
	raw: unknown,
): Promise<CertificateResult> {
	const check = await ready([eventId, id]);
	if (!check.ok) return check;
	const rules = tidyRules(raw);
	if (!rules) return { ok: false, message: RULES_NOT_READ };
	try {
		const done = await asUser(check.user, (tx) =>
			tx.certificate.updateMany({
				where: { id, eventId },
				data: {
					match: rules.match,
					rules: rules.rules as Prisma.InputJsonValue,
				},
			}),
		);
		if (done.count === 0) return { ok: false, message: NOT_FOUND };
		refresh();
		return { ok: true, id };
	} catch (error) {
		const result = failure(error);
		if (result) return result;
		throw error;
	}
}

export type AudienceResult =
	| { ok: true; count: number; guests: AudienceGuest[] }
	| { ok: false; message: string };

/** Who the rules pick right now, before they are saved: the live count. */
export async function previewCertificateAudience(
	eventId: string,
	raw: unknown,
): Promise<AudienceResult> {
	const user = await actingUser();
	if (!recordId.safeParse(eventId).success)
		return { ok: false, message: NOT_FOUND };
	const rules = tidyRules(raw);
	if (!rules) return { ok: false, message: RULES_NOT_READ };
	const found = await asUser(user, (tx) => audience(tx, eventId, rules));
	return { ok: true, ...found };
}

export type PickedGuest = { id: string; name: string; email: string };

/** At most this many emails pasted at once (the picked rule's own limit). */
const PASTE_MAX = 500;
const EMAIL = /[^\s,;<>"']+@[^\s,;<>"']+\.[^\s,;<>"']+/g;

/**
 * Confirmed guests to pick by hand: those whose name or email has the
 * words typed, or, for a pasted list of emails, each of them, with the
 * emails no confirmed guest has.
 */
export async function findCertificateGuests(
	eventId: string,
	text: string,
): Promise<
	| { ok: true; guests: PickedGuest[]; missing: string[] }
	| { ok: false; message: string }
> {
	const user = await actingUser();
	if (!recordId.safeParse(eventId).success)
		return { ok: false, message: NOT_FOUND };
	const query = String(text).trim().slice(0, 20_000);
	if (!query) return { ok: true, guests: [], missing: [] };
	const emails = [
		...new Set((query.match(EMAIL) ?? []).map((e) => e.toLowerCase())),
	].slice(0, PASTE_MAX);
	const select = { id: true, attendeeName: true, attendeeEmail: true } as const;
	const rows = await asUser(user, (tx) =>
		emails.length > 1
			? tx.registration.findMany({
					where: {
						eventId,
						status: "confirmed",
						attendeeEmail: { in: emails },
					},
					orderBy: { attendeeName: "asc" },
					select,
				})
			: tx.registration.findMany({
					where: {
						eventId,
						status: "confirmed",
						OR: [
							{
								attendeeName: {
									contains: query.slice(0, 100),
									mode: "insensitive",
								},
							},
							{
								attendeeEmail: {
									contains: query.slice(0, 100),
									mode: "insensitive",
								},
							},
						],
					},
					orderBy: { attendeeName: "asc" },
					take: 20,
					select,
				}),
	);
	const guests = rows.map((r) => ({
		id: r.id,
		name: r.attendeeName,
		email: r.attendeeEmail,
	}));
	const have = new Set(guests.map((g) => g.email.toLowerCase()));
	return {
		ok: true,
		guests,
		missing: emails.length > 1 ? emails.filter((e) => !have.has(e)) : [],
	};
}
