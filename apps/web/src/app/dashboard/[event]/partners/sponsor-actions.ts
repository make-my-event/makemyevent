"use server";

import {
	readSponsor,
	readSponsorTier,
	recordId,
	type SponsorField,
	SPONSOR_TIERS_MAX,
	type SponsorTierField,
	SPONSORS_MAX,
	sponsorInput,
	sponsorTierInput,
} from "@makemyevent/core";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { asUser } from "@/lib/db";
import { publicPageChanged } from "@/lib/public-event";
import { limited } from "@/lib/rate-limit";
import { actingUser } from "@/lib/require-user";
import { removeImages } from "@/lib/storage";

/**
 * The Partners and sponsors card's writes. Each runs as the person signed
 * in, under row-level security: the owner, admins and organizers can change
 * an event's sponsors, and the database refuses anyone else whatever this is
 * sent. The code here only turns refusals and bad input into words.
 */

export type SponsorResult<F extends string> =
	| { ok: true }
	| { ok: false; field: F | null; message: string };

const NOT_ALLOWED =
	"You can’t change this event. Ask its owner or an admin for the Organizer role.";
const CHANGED = "This list changed meanwhile. Reload the page and try again.";

const order = z.array(recordId).min(1).max(SPONSORS_MAX);

function refused(error: unknown): boolean {
	const text = error instanceof Error ? error.message : "";
	return /row-level security|permission denied|not allowed/.test(text);
}

/** This tab and the public page show the change. */
function changed(slug: string, eventId: string) {
	revalidatePath(`/dashboard/${encodeURIComponent(slug)}/partners`);
	publicPageChanged(eventId);
}

async function start(eventId: string, ...ids: (string | null)[]) {
	const user = await actingUser();
	if (
		!recordId.safeParse(eventId).success ||
		ids.some((id) => id !== null && !recordId.safeParse(id).success)
	)
		return { error: "That wasn’t found. Reload the page and try again." };
	const slow = await limited("event.write", { user: user.id });
	if (slow) return { error: slow.message };
	return { user };
}

/** A new tier, or a tier's name and logo size changed (tierId given). */
export async function saveSponsorTier(
	eventId: string,
	slug: string,
	tierId: string | null,
	input: unknown,
): Promise<SponsorResult<SponsorTierField>> {
	const began = await start(eventId, tierId);
	if ("error" in began)
		return { ok: false, field: null, message: began.error ?? NOT_ALLOWED };
	const parsed = sponsorTierInput.safeParse(input);
	if (!parsed.success)
		return { ok: false, field: null, message: "That could not be read." };
	const read = readSponsorTier(parsed.data);
	if (!read.ok) return read;

	try {
		const result = await asUser(began.user, async (tx) => {
			if (tierId) {
				const { count } = await tx.eventSponsorTier.updateMany({
					where: { id: tierId, eventId },
					data: read.value,
				});
				return count === 0 ? NOT_ALLOWED : null;
			}
			const held = await tx.eventSponsorTier.count({ where: { eventId } });
			if (held >= SPONSOR_TIERS_MAX)
				return `An event can have up to ${SPONSOR_TIERS_MAX} tiers.`;
			await tx.eventSponsorTier.create({
				data: { ...read.value, eventId, position: held },
			});
			return null;
		});
		if (result) return { ok: false, field: null, message: result };
	} catch (error) {
		if (refused(error)) return { ok: false, field: null, message: NOT_ALLOWED };
		throw error;
	}
	changed(slug, eventId);
	return { ok: true };
}

/** A tier and every sponsor in it; their logos go last. */
export async function deleteSponsorTier(
	eventId: string,
	slug: string,
	tierId: string,
): Promise<SponsorResult<never>> {
	const began = await start(eventId, tierId);
	if ("error" in began)
		return { ok: false, field: null, message: began.error ?? NOT_ALLOWED };
	const logos = await asUser(began.user, async (tx) => {
		const sponsors = await tx.eventSponsor.findMany({
			where: { tierId, eventId },
			select: { logoPath: true },
		});
		const { count } = await tx.eventSponsorTier.deleteMany({
			where: { id: tierId, eventId },
		});
		if (count === 0) return null;
		// The tiers after it close the gap.
		const rest = await tx.eventSponsorTier.findMany({
			where: { eventId },
			orderBy: { position: "asc" },
			select: { id: true },
		});
		for (const [position, row] of rest.entries())
			await tx.eventSponsorTier.updateMany({
				where: { id: row.id, eventId },
				data: { position },
			});
		return sponsors.flatMap((s) => (s.logoPath ? [s.logoPath] : []));
	});
	if (logos === null) return { ok: false, field: null, message: NOT_ALLOWED };
	await removeImages(logos).catch(() => {});
	changed(slug, eventId);
	return { ok: true };
}

/** The tiers' new order, from a drag: every tier of the event. */
export async function reorderSponsorTiers(
	eventId: string,
	slug: string,
	ids: unknown,
): Promise<SponsorResult<never>> {
	const began = await start(eventId);
	if ("error" in began)
		return { ok: false, field: null, message: began.error ?? NOT_ALLOWED };
	const list = order.safeParse(ids);
	if (!list.success) return { ok: false, field: null, message: CHANGED };
	try {
		const result = await asUser(began.user, async (tx) => {
			const held = await tx.eventSponsorTier.findMany({
				where: { eventId },
				select: { id: true },
			});
			const known = new Set(held.map((t) => t.id));
			if (
				held.length !== list.data.length ||
				!list.data.every((id) => known.has(id))
			)
				return CHANGED;
			for (const [position, id] of list.data.entries()) {
				const { count } = await tx.eventSponsorTier.updateMany({
					where: { id, eventId },
					data: { position },
				});
				// Undo everything rather than save half an order.
				if (count === 0) throw new Error("permission denied");
			}
			return null;
		});
		if (result) return { ok: false, field: null, message: result };
	} catch (error) {
		if (refused(error)) return { ok: false, field: null, message: NOT_ALLOWED };
		throw error;
	}
	changed(slug, eventId);
	return { ok: true };
}

/**
 * A new sponsor, or one changed (sponsorId given). Moved to another tier, it
 * goes to that tier's end. A replaced or removed logo's file goes last.
 */
export async function saveSponsor(
	eventId: string,
	slug: string,
	sponsorId: string | null,
	input: unknown,
): Promise<SponsorResult<SponsorField>> {
	const began = await start(eventId, sponsorId);
	if ("error" in began)
		return { ok: false, field: null, message: began.error ?? NOT_ALLOWED };
	const parsed = sponsorInput.safeParse(input);
	if (!parsed.success)
		return { ok: false, field: null, message: "That could not be read." };
	const read = readSponsor(eventId, parsed.data);
	if (!read.ok) return read;
	const value = read.value;
	if (!recordId.safeParse(value.tierId).success)
		return { ok: false, field: "tierId", message: "Pick a tier." };

	let previousLogo: string | null = null;
	try {
		const result = await asUser(began.user, async (tx) => {
			const tier = await tx.eventSponsorTier.findFirst({
				where: { id: value.tierId, eventId },
				select: { id: true },
			});
			if (!tier) return CHANGED;
			const end = await tx.eventSponsor.count({
				where: { tierId: value.tierId, eventId },
			});
			if (sponsorId) {
				const before = await tx.eventSponsor.findFirst({
					where: { id: sponsorId, eventId },
					select: { tierId: true, logoPath: true },
				});
				if (!before) return CHANGED;
				const { count } = await tx.eventSponsor.updateMany({
					where: { id: sponsorId, eventId },
					data: {
						...value,
						...(before.tierId === value.tierId ? {} : { position: end }),
					},
				});
				if (count === 0) return NOT_ALLOWED;
				if (before.logoPath !== value.logoPath) previousLogo = before.logoPath;
				return null;
			}
			const held = await tx.eventSponsor.count({ where: { eventId } });
			if (held >= SPONSORS_MAX)
				return `An event can have up to ${SPONSORS_MAX} sponsors.`;
			await tx.eventSponsor.create({
				data: { ...value, eventId, position: end },
			});
			return null;
		});
		if (result) return { ok: false, field: null, message: result };
	} catch (error) {
		if (refused(error)) return { ok: false, field: null, message: NOT_ALLOWED };
		throw error;
	}
	if (previousLogo) await removeImages([previousLogo]).catch(() => {});
	changed(slug, eventId);
	return { ok: true };
}

export async function deleteSponsor(
	eventId: string,
	slug: string,
	sponsorId: string,
): Promise<SponsorResult<never>> {
	const began = await start(eventId, sponsorId);
	if ("error" in began)
		return { ok: false, field: null, message: began.error ?? NOT_ALLOWED };
	const logo = await asUser(began.user, async (tx) => {
		const before = await tx.eventSponsor.findFirst({
			where: { id: sponsorId, eventId },
			select: { logoPath: true },
		});
		const { count } = await tx.eventSponsor.deleteMany({
			where: { id: sponsorId, eventId },
		});
		return count === 0 ? undefined : (before?.logoPath ?? null);
	});
	if (logo === undefined)
		return { ok: false, field: null, message: NOT_ALLOWED };
	if (logo) await removeImages([logo]).catch(() => {});
	changed(slug, eventId);
	return { ok: true };
}

/** One tier's sponsors in their new order, from a drag. */
export async function reorderSponsors(
	eventId: string,
	slug: string,
	tierId: string,
	ids: unknown,
): Promise<SponsorResult<never>> {
	const began = await start(eventId, tierId);
	if ("error" in began)
		return { ok: false, field: null, message: began.error ?? NOT_ALLOWED };
	const list = order.safeParse(ids);
	if (!list.success) return { ok: false, field: null, message: CHANGED };
	try {
		const result = await asUser(began.user, async (tx) => {
			const held = await tx.eventSponsor.findMany({
				where: { tierId, eventId },
				select: { id: true },
			});
			const known = new Set(held.map((s) => s.id));
			if (
				held.length !== list.data.length ||
				!list.data.every((id) => known.has(id))
			)
				return CHANGED;
			for (const [position, id] of list.data.entries()) {
				const { count } = await tx.eventSponsor.updateMany({
					where: { id, eventId },
					data: { position },
				});
				if (count === 0) throw new Error("permission denied");
			}
			return null;
		});
		if (result) return { ok: false, field: null, message: result };
	} catch (error) {
		if (refused(error)) return { ok: false, field: null, message: NOT_ALLOWED };
		throw error;
	}
	changed(slug, eventId);
	return { ok: true };
}
