"use server";

import { randomUUID } from "node:crypto";
import { recordId, zonedToUtc } from "@makemyevent/core";
import { Prisma } from "@makemyevent/db";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { asUser } from "@/lib/db";
import { emailConfigured } from "@/lib/email";
import { env } from "@/lib/env";
import {
	cleanCode,
	inviteToken,
	inviteUrl,
	newAccessCode,
	tokenHash,
} from "@/lib/invite-token";
import { masterKey } from "@/lib/pass-token";
import { limited } from "@/lib/rate-limit";
import { actingUser } from "@/lib/require-user";
import {
	ticketInviteHtml,
	ticketInviteSubject,
	ticketInviteText,
} from "./ticket-invite-email";
import { sendEventEmail } from "@/lib/event-email";
import { inviteMailOf, overLimitText, PAUSED_TEXT } from "@/lib/invite-mail";
import { inviteTags } from "@/lib/resend-webhook";

/**
 * An invite-only ticket's ways in (20261218100000_ticket_invites): share
 * links, access codes and email invitations, made and turned off by those
 * who manage the event, under row-level security. Who may use one, and how
 * often, is the database's to decide when someone registers.
 */

export type InviteResult =
	| { ok: true; message?: string }
	| { ok: false; message: string };

const NOT_ALLOWED =
	"You can't change this event's tickets. Ask its owner or an admin for the Organizer role.";
/** Enough for any ticket, and a bound on one panel. */
const INVITES_MAX = 500;
/** Emails in one go. */
const EMAILS_MAX = 50;
const LABEL_MAX = 60;

const refused = (message = NOT_ALLOWED): InviteResult => ({
	ok: false,
	message,
});

function refresh() {
	revalidatePath("/dashboard/[event]/tickets", "page");
}

const shared = z.object({
	label: z.string().max(200),
	/** Blank: no limit. */
	maxUses: z.string().max(9),
	/** datetime-local on the event's clock; blank: no end. */
	expires: z.string().max(20),
});

const linkInput = shared;
const codeInput = shared.extend({
	/** Blank: one is made. */
	code: z.string().max(40),
});

type Limits = {
	label: string | null;
	maxUses: number | null;
	expiresAt: Date | null;
};

function readLimits(
	raw: z.infer<typeof shared>,
	timeZone: string | null,
): Limits | { error: string } {
	const label = raw.label.trim().replace(/\s+/g, " ");
	if (label.length > LABEL_MAX)
		return { error: `Keep the name under ${LABEL_MAX} characters.` };
	let maxUses: number | null = null;
	if (raw.maxUses.trim()) {
		maxUses = /^\d{1,6}$/.test(raw.maxUses.trim())
			? Number(raw.maxUses.trim())
			: Number.NaN;
		if (!Number.isInteger(maxUses) || maxUses < 1)
			return { error: "Enter how many times it can be used, 1 or more." };
	}
	let expiresAt: Date | null = null;
	if (raw.expires) {
		if (!timeZone)
			return {
				error: "Set the event's date and time zone first, on Event Page.",
			};
		const [date = "", time = ""] = raw.expires.split("T");
		expiresAt = zonedToUtc(date, time.slice(0, 5), timeZone);
		if (!expiresAt) return { error: "That date or time is not valid." };
		if (expiresAt <= new Date())
			return { error: "Choose an end in the future." };
	}
	return { label: label || null, maxUses, expiresAt };
}

/** The ticket, as the one signed in sees it: null when not theirs to manage. */
async function ticketOf(
	user: Awaited<ReturnType<typeof actingUser>>,
	eventId: string,
	ticketId: string,
) {
	return asUser(user, async (tx) => {
		const ticket = await tx.ticketType.findFirst({
			where: { id: ticketId, eventId },
			select: {
				id: true,
				name: true,
				event: {
					select: {
						title: true,
						slug: true,
						timeZone: true,
						startsAt: true,
						organizationId: true,
						hostUserId: true,
					},
				},
			},
		});
		if (!ticket) return null;
		const held = await tx.ticketInvite.count({
			where: { ticketTypeId: ticketId, revokedAt: null },
		});
		return { ...ticket, held };
	});
}

function known(error: unknown): InviteResult | null {
	const text = error instanceof Error ? error.message : "";
	if (
		error instanceof Prisma.PrismaClientKnownRequestError &&
		error.code === "P2002"
	)
		return refused("That code is already used at this event. Choose another.");
	if (/row-level security|permission denied/.test(text)) return refused();
	return null;
}

/** A new share link for one ticket. */
export async function createInviteLink(
	eventId: string,
	ticketId: string,
	raw: unknown,
): Promise<InviteResult> {
	const user = await actingUser();
	const parsed = linkInput.safeParse(raw);
	if (
		!recordId.safeParse(eventId).success ||
		!recordId.safeParse(ticketId).success ||
		!parsed.success
	)
		return refused("That change could not be made.");
	const slow = await limited("event.write", { user: user.id });
	if (slow) return refused(slow.message);
	const master = masterKey();
	if (!master)
		return refused("Share links need TICKET_SIGNING_KEY set on this site.");

	const ticket = await ticketOf(user, eventId, ticketId);
	if (!ticket) return refused();
	if (ticket.held >= INVITES_MAX)
		return refused(`A ticket can have up to ${INVITES_MAX} invites.`);
	const limits = readLimits(parsed.data, ticket.event.timeZone);
	if ("error" in limits) return refused(limits.error);

	const id = randomUUID();
	try {
		await asUser(user, (tx) =>
			tx.ticketInvite.create({
				data: {
					id,
					ticketTypeId: ticketId,
					eventId,
					kind: "link",
					tokenHash: new Uint8Array(tokenHash(inviteToken(master, id))),
					...limits,
				},
				select: { id: true },
			}),
		);
	} catch (error) {
		const result = known(error);
		if (result) return result;
		throw error;
	}
	refresh();
	return { ok: true };
}

/** A new access code for one ticket: the one typed, or a new one. */
export async function createAccessCode(
	eventId: string,
	ticketId: string,
	raw: unknown,
): Promise<InviteResult> {
	const user = await actingUser();
	const parsed = codeInput.safeParse(raw);
	if (
		!recordId.safeParse(eventId).success ||
		!recordId.safeParse(ticketId).success ||
		!parsed.success
	)
		return refused("That change could not be made.");
	const slow = await limited("event.write", { user: user.id });
	if (slow) return refused(slow.message);

	const ticket = await ticketOf(user, eventId, ticketId);
	if (!ticket) return refused();
	if (ticket.held >= INVITES_MAX)
		return refused(`A ticket can have up to ${INVITES_MAX} invites.`);
	const limits = readLimits(parsed.data, ticket.event.timeZone);
	if ("error" in limits) return refused(limits.error);
	const typed = parsed.data.code.trim();
	const code = typed ? cleanCode(typed) : newAccessCode();
	if (!code) return refused("Use 6 to 32 letters and digits, with no spaces.");

	try {
		await asUser(user, (tx) =>
			tx.ticketInvite.create({
				data: {
					ticketTypeId: ticketId,
					eventId,
					kind: "code",
					code,
					...limits,
				},
				select: { id: true },
			}),
		);
	} catch (error) {
		const result = known(error);
		if (result) return result;
		throw error;
	}
	refresh();
	return { ok: true };
}

const emailList = z
	.string()
	.max(20_000)
	.transform((text) => [
		...new Set(
			text
				.split(/[\s,;]+/)
				.map((e) => e.trim().toLowerCase())
				.filter(Boolean),
		),
	]);
const validEmail = z.email();

/**
 * Invites people by email: each gets their own link, which only their email
 * can use, once. Someone already invited to this ticket is sent theirs
 * again rather than a second one.
 */
export async function inviteByEmail(
	eventId: string,
	ticketId: string,
	raw: unknown,
): Promise<InviteResult> {
	const user = await actingUser();
	const parsed = emailList.safeParse(raw);
	if (
		!recordId.safeParse(eventId).success ||
		!recordId.safeParse(ticketId).success ||
		!parsed.success
	)
		return refused("That change could not be made.");
	const emails = parsed.data;
	if (emails.length === 0) return refused("Enter at least one email.");
	if (emails.length > EMAILS_MAX)
		return refused(`Invite up to ${EMAILS_MAX} people at a time.`);
	const wrong = emails.find(
		(e) => e.length > 254 || !validEmail.safeParse(e).success,
	);
	if (wrong) return refused(`"${wrong}" isn't an email address.`);
	if (!emailConfigured())
		return refused("Email isn't set up on this site yet.");
	const master = masterKey();
	if (!master)
		return refused("Invitations need TICKET_SIGNING_KEY set on this site.");
	const slow = await limited("event.write", { user: user.id });
	if (slow) return refused(slow.message);

	const ticket = await ticketOf(user, eventId, ticketId);
	if (!ticket) return refused();
	if (ticket.held + emails.length > INVITES_MAX)
		return refused(`A ticket can have up to ${INVITES_MAX} invites.`);

	// This week's invite emails through MakeMyEvent's mail, all or none,
	// before anything is made: null when the organization's own server sends.
	let claim: bigint | null;
	try {
		claim = await asUser(user, async (tx) => {
			const [row] = await tx.$queryRaw<{ id: bigint | null }[]>`
				SELECT app.claim_invite_mail(${eventId}::uuid, ${emails.length}::int) AS id`;
			return row?.id ?? null;
		});
	} catch (error) {
		const text = error instanceof Error ? error.message : "";
		if (text.includes("invite mail: paused")) return refused(PAUSED_TEXT);
		if (/invite mail: over \d+/.test(text)) {
			const mail = await asUser(user, (tx) => inviteMailOf(tx, eventId));
			return refused(overLimitText(mail, emails.length));
		}
		if (text.includes("invite mail: not allowed")) return refused();
		const result = known(error);
		if (result) return result;
		throw error;
	}

	// One row per person: the ones already invited keep theirs (turned back
	// on, if it was turned off).
	let rows: { id: string; email: string }[];
	try {
		rows = await asUser(user, async (tx) => {
			const existing = await tx.ticketInvite.findMany({
				where: { ticketTypeId: ticketId, kind: "email", email: { in: emails } },
				select: { id: true, email: true, revokedAt: true },
			});
			const off = existing.filter((r) => r.revokedAt !== null).map((r) => r.id);
			if (off.length > 0)
				await tx.ticketInvite.updateMany({
					where: { id: { in: off } },
					data: { revokedAt: null },
				});
			const have = new Set(existing.map((r) => r.email));
			const fresh = emails
				.filter((email) => !have.has(email))
				.map((email) => ({ id: randomUUID(), email }));
			if (fresh.length > 0)
				await tx.ticketInvite.createMany({
					data: fresh.map((r) => ({
						id: r.id,
						ticketTypeId: ticketId,
						eventId,
						kind: "email",
						email: r.email,
						tokenHash: new Uint8Array(tokenHash(inviteToken(master, r.id))),
					})),
				});
			return [
				...existing.map((r) => ({ id: r.id, email: r.email ?? "" })),
				...fresh,
			];
		});
	} catch (error) {
		if (claim !== null)
			await asUser(
				user,
				(tx) =>
					tx.$executeRaw`SELECT app.settle_invite_mail(${claim}::bigint, 0)`,
			);
		const result = known(error);
		if (result) return result;
		throw error;
	}

	const zone = ticket.event.timeZone;
	const when =
		ticket.event.startsAt && zone
			? new Intl.DateTimeFormat("en-IN", {
					weekday: "short",
					day: "numeric",
					month: "short",
					hour: "numeric",
					minute: "2-digit",
					timeZone: zone,
				}).format(ticket.event.startsAt)
			: null;
	const tags = inviteTags(
		eventId,
		ticket.event.organizationId
			? { organizationId: ticket.event.organizationId }
			: { hostUserId: ticket.event.hostUserId },
	);
	let sent = 0;
	const failed: string[] = [];
	for (const row of rows) {
		const wait = await limited("ticket.invite_email", {
			user: user.id,
			email: row.email,
		});
		if (wait) {
			failed.push(row.email);
			continue;
		}
		const details = {
			eventTitle: ticket.event.title,
			ticketName: ticket.name,
			when,
			email: row.email,
			url: inviteUrl(
				env.appUrl,
				ticket.event.slug,
				inviteToken(master, row.id),
			),
		};
		const result = await sendEventEmail(eventId, {
			to: row.email,
			subject: ticketInviteSubject(details),
			html: ticketInviteHtml(details),
			text: ticketInviteText(details),
			// Sent again later is a new email, so a new key each time.
			idempotencyKey: `ticket-invite:${row.id}:${Date.now()}`,
			// How a bounce or spam report on it finds this sender.
			tags,
		});
		if (result.ok) sent += 1;
		else failed.push(row.email);
	}
	// What didn't go out goes back to this week's limit.
	if (claim !== null && sent < emails.length)
		await asUser(
			user,
			(tx) =>
				tx.$executeRaw`SELECT app.settle_invite_mail(${claim}::bigint, ${sent}::int)`,
		);
	refresh();
	if (failed.length > 0)
		return {
			ok: false,
			message: `Invited ${sent}. Couldn't email ${failed.join(", ")}: try again later.`,
		};
	return { ok: true, message: `Invited ${sent}.` };
}

/** Stops an invite working at once. Bookings made with it keep their places. */
export async function turnOffInvite(
	eventId: string,
	inviteId: string,
): Promise<InviteResult> {
	const user = await actingUser();
	if (
		!recordId.safeParse(eventId).success ||
		!recordId.safeParse(inviteId).success
	)
		return refused();
	const slow = await limited("event.write", { user: user.id });
	if (slow) return refused(slow.message);
	const { count } = await asUser(user, (tx) =>
		tx.ticketInvite.updateMany({
			where: { id: inviteId, eventId, revokedAt: null },
			data: { revokedAt: new Date() },
		}),
	);
	if (count === 0) return refused();
	refresh();
	return { ok: true };
}
