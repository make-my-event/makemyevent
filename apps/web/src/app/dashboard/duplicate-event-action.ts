"use server";

import {
	defaultPassDesign,
	EVENT_TITLE_MAX,
	type MemberRole,
	numberedSlug,
	recordId,
	slugFromTitle,
} from "@makemyevent/core";
import { revalidatePath } from "next/cache";
import { asUser } from "@/lib/db";
import { limited } from "@/lib/rate-limit";
import { actingUser, requireUser } from "@/lib/require-user";
import { copyImage, imageUrl } from "@/lib/storage";
import type { CurrentUser } from "@/lib/supabase/identity";
import { sendTeamInvite } from "./[event]/overview/send-team-invite";

/** What Duplicate's popup is told: where the copy is, and what to say first. */
export type DuplicateResult =
	| {
			ok: true;
			href: string;
			/** Team members whose invitation email didn't go, with why. */
			unsent: { email: string; reason: string }[];
	  }
	| { ok: false; message: string };

/** What the popup lists before the copy is made. */
export type DuplicatePreview =
	| { ok: true; team: number; tickets: number; questions: number }
	| { ok: false; message: string };

const NOT_YOURS = "Only the event’s owner can duplicate it.";
const NOT_FOUND = "That event was not found.";

/** Numbered addresses tried before falling back to a random ending. */
const NUMBERED_ATTEMPTS = 20;

/** The counts the popup shows, under the owner's own row-level security. */
export async function duplicatePreview(
	eventId: string,
): Promise<DuplicatePreview> {
	const user = await actingUser();
	if (!recordId.safeParse(eventId).success)
		return { ok: false, message: NOT_FOUND };
	// Asked only on the way to duplicating: counted with the event's writes.
	const slow = await limited("event.write", { user: user.id });
	if (slow) return { ok: false, message: slow.message };
	return asUser(user, async (tx) => {
		const event = await tx.event.findUnique({
			where: { id: eventId },
			select: { hostUserId: true },
		});
		if (!event || event.hostUserId !== user.id)
			return { ok: false, message: NOT_YOURS };
		const team = await tx.eventMember.count({ where: { eventId } });
		const tickets = await tx.ticketType.count({ where: { eventId } });
		const questions = await tx.formField.count({
			where: { eventId, archivedAt: null },
		});
		return { ok: true, team, tickets, questions };
	});
}

/** The database's refusals (20261204150000_duplicate_event), said plainly. */
const REFUSALS: [RegExp, string][] = [
	[/duplicate: not yours/, NOT_YOURS],
	[
		/duplicate: organization/,
		"This event belongs to an organization you no longer organize for, so you can’t copy it.",
	],
	[
		/duplicate: two-step/,
		"Copying the team invites people. Enter your two-step sign-in code first, then try again.",
	],
];

/**
 * Makes a private draft copy of an event its owner chose: details, links,
 * tickets, pass designs, form, doors, door checks, groups and team, in one step of the database
 * (app.duplicate_event). Never its guests, dates or orders.
 *
 * Then its images are copied to the copy's own folder, so changing either
 * event's poster later leaves the other's alone, and the team are emailed
 * their invitations, as Add member does.
 *
 * The address comes from the original's name, numbered when taken:
 * carnival-2, carnival-3…
 */
export async function duplicateEvent(
	eventId: string,
): Promise<DuplicateResult> {
	if (!recordId.safeParse(eventId).success)
		return { ok: false, message: NOT_FOUND };
	const first = await actingUser();
	const source = await asUser(first, (tx) =>
		tx.event.findUnique({
			where: { id: eventId },
			select: {
				hostUserId: true,
				title: true,
				posterPath: true,
				logoPath: true,
				about: true,
				_count: { select: { members: true } },
			},
		}),
	);
	if (!source || source.hostUserId !== first.id)
		return { ok: false, message: NOT_YOURS };
	// A team comes across as invitations: that brings people in.
	const user =
		source._count.members > 0
			? await requireUser("/dashboard", "people")
			: first;

	const slow = await limited("event.create", { user: user.id });
	if (slow) return { ok: false, message: slow.message };

	const title = `Copy of ${source.title}`.slice(0, EVENT_TITLE_MAX).trim();
	const base = slugFromTitle(source.title);
	let made: { id: string; slug: string } | null = null;
	try {
		for (
			let attempt = 1;
			attempt <= NUMBERED_ATTEMPTS + 1 && !made;
			attempt++
		) {
			const slug =
				attempt <= NUMBERED_ATTEMPTS
					? numberedSlug(base, attempt)
					: numberedSlug(base, 1000 + Math.floor(Math.random() * 9000));
			const id = await asUser(user, async (tx) => {
				const rows = await tx.$queryRaw<{ id: string | null }[]>`
					SELECT app.duplicate_event(${eventId}::uuid, ${slug}, ${title})::text AS id`;
				return rows[0]?.id ?? null;
			});
			if (id) made = { id, slug };
		}
	} catch (error) {
		const text = error instanceof Error ? error.message : "";
		for (const [pattern, message] of REFUSALS)
			if (pattern.test(text)) return { ok: false, message };
		throw error;
	}
	if (!made)
		return {
			ok: false,
			message: "No free address for the copy. Try again in a moment.",
		};

	await copyMedia(user, eventId, made.id, source);
	await copyPassArt(user, eventId, made.id);
	const unsent = await inviteTeam(user, made.id, made.slug, title);

	revalidatePath("/dashboard", "layout");
	return {
		ok: true,
		href: `/dashboard/${encodeURIComponent(made.slug)}/edit`,
		unsent,
	};
}

/** The files behind a poster or logo path (as the media route names them). */
function filesOf(kind: "poster" | "logo", base: string | null): string[] {
	if (!base) return [];
	return kind === "poster"
		? [`${base}-1080.webp`, `${base}-540.webp`]
		: [`${base}-256.webp`];
}

/** Every image address in the About document. */
function aboutImages(node: unknown, into: string[] = []): string[] {
	if (Array.isArray(node)) for (const child of node) aboutImages(child, into);
	else if (node && typeof node === "object") {
		const { type, attrs, content } = node as {
			type?: unknown;
			attrs?: { src?: unknown };
			content?: unknown;
		};
		if (type === "image" && typeof attrs?.src === "string")
			into.push(attrs.src);
		aboutImages(content, into);
	}
	return into;
}

/** The About document without the images whose copy failed. */
function withoutImages(node: unknown, lost: Set<string>): unknown {
	if (Array.isArray(node))
		return node
			.filter(
				(child) =>
					!(
						child &&
						typeof child === "object" &&
						(child as { type?: unknown }).type === "image" &&
						lost.has(
							String((child as { attrs?: { src?: unknown } }).attrs?.src),
						)
					),
			)
			.map((child) => withoutImages(child, lost));
	if (node && typeof node === "object") {
		const copy = { ...(node as Record<string, unknown>) };
		if ("content" in copy) copy.content = withoutImages(copy.content, lost);
		return copy;
	}
	return node;
}

/**
 * Copies the original's poster, logo and About images to the files the
 * copy already names (events/<copy id>/...). One that fails to copy is
 * dropped from the copy rather than left pointing at nothing; the host
 * can upload it again.
 */
async function copyMedia(
	user: CurrentUser,
	fromId: string,
	toId: string,
	source: {
		posterPath: string | null;
		logoPath: string | null;
		about: unknown;
	},
) {
	const fromFolder = `events/${fromId}/`;
	const toFolder = `events/${toId}/`;
	// Into the copy's folder, wherever the original's file is (as the
	// database named it).
	const moved = (path: string) => path.replace(/^events\/[^/]+\//, toFolder);
	const copies = async (paths: string[]) => {
		const results = await Promise.allSettled(
			paths.map((path) => copyImage(path, moved(path))),
		);
		return results.every((result) => result.status === "fulfilled");
	};

	const ownUrl = imageUrl(fromFolder);
	const urlPrefix = ownUrl.slice(0, ownUrl.length - fromFolder.length);
	const aboutSrcs = aboutImages(source.about).filter((src) =>
		src.startsWith(ownUrl),
	);
	const [poster, logo, ...about] = await Promise.all([
		copies(filesOf("poster", source.posterPath)),
		copies(filesOf("logo", source.logoPath)),
		...aboutSrcs.map((src) => copies([src.slice(urlPrefix.length)])),
	]);
	const lost = new Set(
		aboutSrcs
			.filter((_, i) => !about[i])
			.map((src) => src.replace(fromFolder, toFolder)),
	);
	if (poster && logo && lost.size === 0) return;

	await asUser(user, async (tx) => {
		const copy = await tx.event.findUnique({
			where: { id: toId },
			select: { about: true },
		});
		await tx.event.update({
			where: { id: toId },
			data: {
				...(poster ? {} : { posterPath: null }),
				...(logo ? {} : { logoPath: null }),
				...(lost.size > 0 && copy?.about
					? { about: withoutImages(copy.about, lost) as object }
					: {}),
			},
			select: { id: true },
		});
	});
}

/**
 * Copies the original's own pass artwork to the names the copy's designs
 * already give it (events/<copy id>/pass-...). A design whose picture fails
 * to copy goes back to the default artwork, its layers kept, rather than
 * pointing at nothing; the host can upload it again.
 */
async function copyPassArt(user: CurrentUser, fromId: string, toId: string) {
	const fromFolder = `events/${fromId}/`;
	const toFolder = `events/${toId}/`;
	const rows = await asUser(user, (tx) =>
		tx.ticketDesign.findMany({
			where: { eventId: toId, imagePath: { not: null } },
			select: { imagePath: true },
		}),
	);
	const paths = [
		...new Set(rows.map((r) => r.imagePath).filter((p): p is string => !!p)),
	];
	if (paths.length === 0) return;
	const results = await Promise.allSettled(
		paths.map((path) => copyImage(path.replace(toFolder, fromFolder), path)),
	);
	const lost = paths.filter((_, i) => results[i]?.status !== "fulfilled");
	if (lost.length === 0) return;
	const fallback = defaultPassDesign();
	await asUser(user, (tx) =>
		tx.ticketDesign.updateMany({
			where: { eventId: toId, imagePath: { in: lost } },
			data: {
				base: fallback.base,
				accent: fallback.accent,
				imagePath: null,
				imageTone: null,
			},
		}),
	);
}

/** Emails the copy's team their invitations; who didn't get one, and why. */
async function inviteTeam(
	user: CurrentUser,
	eventId: string,
	slug: string,
	title: string,
) {
	const members = await asUser(user, (tx) =>
		tx.eventMember.findMany({
			where: { eventId },
			select: { email: true, role: true },
			orderBy: { email: "asc" },
		}),
	);
	const unsent: { email: string; reason: string }[] = [];
	for (const member of members) {
		const reason = await sendTeamInvite(
			user,
			member.email,
			member.role as MemberRole,
			title,
			slug,
		);
		if (reason) unsent.push({ email: member.email, reason });
	}
	return unsent;
}
