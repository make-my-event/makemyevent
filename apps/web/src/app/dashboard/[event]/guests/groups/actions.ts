"use server";

import { GROUP_NAME_MAX, groupSetup, recordId } from "@makemyevent/core";
import { revalidatePath } from "next/cache";
import { asUser } from "@/lib/db";
import { limited } from "@/lib/rate-limit";
import { actingUser } from "@/lib/require-user";

/**
 * Group Guests' writes (scratch/group-guests-plan.md), as the person signed
 * in. The database holds every rule and does the placing
 * (app.set_up_groups, app.even_out_groups, app.start_groups_over): who may,
 * how many groups, unique names, and who goes where. Each change is audited.
 */

export type GroupsResult =
	| { ok: true; count?: number }
	| { ok: false; message: string };

const NOT_ALLOWED =
	"You can't change this event's groups. Ask its owner or an admin for the Organizer role.";

function refusal(error: unknown): string | null {
	const text = error instanceof Error ? error.message : "";
	if (/group name taken/.test(text))
		return "Two groups have the same name. Give each group its own.";
	if (/groups: off/.test(text)) return "Turn groups on first.";
	if (/groups: not confirmed/.test(text))
		return "Only guests with a confirmed place can be in a group.";
	if (/groups: bad input/.test(text))
		return `Use 2 to 50 groups, with names up to ${GROUP_NAME_MAX} characters.`;
	if (/not allowed|permission denied|row-level security/.test(text))
		return NOT_ALLOWED;
	return null;
}

type Acting = Awaited<ReturnType<typeof actingUser>>;

/** Signed in, and a well-formed event id: who acts, or the refusal. */
async function acting(
	eventId: string,
): Promise<{ ok: true; user: Acting } | { ok: false; message: string }> {
	const user = await actingUser();
	if (!recordId.safeParse(eventId).success)
		return { ok: false, message: NOT_ALLOWED };
	return { ok: true, user };
}

/** The write, as them; the Guests pages refreshed, refusals in words. */
async function run<T>(
	write: () => Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false; message: string }> {
	try {
		const value = await write();
		revalidatePath("/dashboard/[event]/guests", "layout");
		return { ok: true, value };
	} catch (error) {
		const message = refusal(error);
		if (message) return { ok: false, message };
		throw error;
	}
}

/** On or off, when to place, and the groups' names in order. */
export async function saveGroups(
	eventId: string,
	setup: unknown,
): Promise<GroupsResult> {
	const parsed = groupSetup.safeParse(setup);
	if (!parsed.success)
		return {
			ok: false,
			message: `Use 2 to 50 groups, with names up to ${GROUP_NAME_MAX} characters.`,
		};
	const { enabled, mode, names } = parsed.data;
	const who = await acting(eventId);
	if (!who.ok) return who;
	const slow = await limited("guest.groups", { user: who.user.id });
	if (slow) return { ok: false, message: slow.message };
	const result = await run(() =>
		asUser(
			who.user,
			(tx) => tx.$executeRaw`
				SELECT app.set_up_groups(${eventId}::uuid, ${enabled}, ${mode},
					${names.map((n) => n.trim())}::text[])`,
		),
	);
	return result.ok ? { ok: true } : result;
}

/** Moves guests not moved by hand until the groups are even. */
export async function evenOutGroups(eventId: string): Promise<GroupsResult> {
	const who = await acting(eventId);
	if (!who.ok) return who;
	const slow = await limited("guest.groups", { user: who.user.id });
	if (slow) return { ok: false, message: slow.message };
	const result = await run(async () => {
		const rows = await asUser(
			who.user,
			(tx) => tx.$queryRaw<{ moved: number }[]>`
				SELECT app.even_out_groups(${eventId}::uuid) AS moved`,
		);
		return Number(rows[0]?.moved ?? 0);
	});
	return result.ok ? { ok: true, count: result.value } : result;
}

/** Empties every group, forgets hand moves, and splits everyone again. */
export async function startGroupsOver(eventId: string): Promise<GroupsResult> {
	const who = await acting(eventId);
	if (!who.ok) return who;
	const slow = await limited("guest.groups", { user: who.user.id });
	if (slow) return { ok: false, message: slow.message };
	const result = await run(async () => {
		const rows = await asUser(
			who.user,
			(tx) => tx.$queryRaw<{ placed: number }[]>`
				SELECT app.start_groups_over(${eventId}::uuid) AS placed`,
		);
		return Number(rows[0]?.placed ?? 0);
	});
	return result.ok ? { ok: true, count: result.value } : result;
}

/**
 * One guest, moved by hand: into a group, or out of every group (both kept
 * by placing and evening out), or back to being placed automatically.
 */
export async function moveGuestGroup(
	eventId: string,
	registrationId: string,
	to: string,
): Promise<GroupsResult> {
	const who = await acting(eventId);
	if (!who.ok) return who;
	if (!recordId.safeParse(registrationId).success)
		return { ok: false, message: NOT_ALLOWED };
	const auto = to === "auto";
	const group = auto || to === "out" ? null : to;
	if (group !== null && !recordId.safeParse(group).success)
		return { ok: false, message: NOT_ALLOWED };
	const slow = await limited("guest.groups", { user: who.user.id });
	if (slow) return { ok: false, message: slow.message };
	const result = await run(() =>
		asUser(who.user, async (tx) => {
			// The guest must be this event's: the address names the event.
			const guest = await tx.registration.findFirst({
				where: { id: registrationId, eventId },
				select: { id: true },
			});
			if (!guest) throw new Error("not allowed");
			await tx.$queryRaw`
				SELECT app.set_guest_group(${registrationId}::uuid,
					${group}::uuid, ${auto})`;
		}),
	);
	return result.ok ? { ok: true } : result;
}
