"use server";

import { recordId } from "@makemyevent/core";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { asUser } from "@/lib/db";
import { publicPageChanged } from "@/lib/public-event";
import { limited } from "@/lib/rate-limit";
import { syncRefunds } from "@/lib/refunds";
import { bringingPeopleIn } from "@/lib/require-user";
import { publishNeeds } from "./publish-check";

export type EventStatus = "draft" | "published" | "completed" | "cancelled";

const STATUSES: readonly EventStatus[] = [
	"draft",
	"published",
	"completed",
	"cancelled",
];

export type StatusResult =
	| { ok: true }
	| { ok: false; message: string; needs?: string[] };

const NOT_ALLOWED =
	"You can't change this event's status. Ask its owner or an admin for the Organizer role.";

/** The database's refusals (20261204090000_event_status), said plainly. */
const REFUSALS: [RegExp, string][] = [
	[
		/status: has guests/,
		"It can't go back to a draft: people have registered or are paying. Cancel it instead.",
	],
	[/status: already over/, "Its end date has passed, so it stays completed."],
	[/status: cancelled is final/, "A cancelled event can't be changed."],
	[
		/status: not allowed/,
		"That change isn't possible from its current status.",
	],
];

/**
 * Moves the event between Draft, Published, Completed and Cancelled. The
 * database decides which move is allowed (see the migration) and writes each
 * one to the audit log; this checks what a page needs before it goes live,
 * and says a refusal in words.
 *
 * Every move changes what guests can do, so it needs two-step sign-in, like
 * inviting a guest. Row-level security lets only those who manage the event
 * change it. Cancelling sends no email here: the page then sends the notices
 * in batches (cancel-notices.ts), so a big guest list never times out.
 *
 * Currency: publishing an event without one sets INR, the currency Cashfree
 * takes.
 */
export async function setStatus(
	eventId: string,
	to: EventStatus,
): Promise<StatusResult> {
	if (!recordId.safeParse(eventId).success || !STATUSES.includes(to))
		return { ok: false, message: "That event was not found." };
	const user = await bringingPeopleIn("/dashboard");

	const slow = await limited("event.write", { user: user.id });
	if (slow) return { ok: false, message: slow.message };

	try {
		const outcome = await asUser(user, async (tx) => {
			const event = await tx.event.findUnique({
				where: { id: eventId },
				select: {
					slug: true,
					status: true,
					currency: true,
					startsAt: true,
					endsAt: true,
					timeZone: true,
					format: true,
					venueName: true,
					onlineUrl: true,
					_count: {
						select: {
							formFields: { where: { kind: "file", archivedAt: null } },
						},
					},
				},
			});
			if (!event)
				return { result: { ok: false, message: NOT_ALLOWED } as const };
			if (event.status === to) return { result: { ok: true } as const };
			if (to === "published") {
				const needs = publishNeeds({
					...event,
					fileQuestions: event._count.formFields,
				});
				if (needs.length > 0)
					return {
						result: {
							ok: false,
							message: "A few things are needed before it can go live.",
							needs: needs.map((n) => n.text),
						} as const,
					};
			}
			const { count } = await tx.event.updateMany({
				where: { id: eventId },
				data:
					to === "published"
						? { status: to, currency: event.currency ?? "INR" }
						: { status: to },
			});
			if (count === 0)
				return { result: { ok: false, message: NOT_ALLOWED } as const };
			return { result: { ok: true } as const, slug: event.slug };
		});
		if (outcome.result.ok && outcome.slug) {
			publicPageChanged(eventId, outcome.slug);
			revalidatePath("/dashboard", "layout");
			if (to === "cancelled")
				after(() =>
					syncRefunds().catch(() =>
						console.error(
							JSON.stringify({ event: "cancel.refunds_not_started", eventId }),
						),
					),
				);
		}
		return outcome.result;
	} catch (error) {
		const text = error instanceof Error ? error.message : "";
		for (const [pattern, message] of REFUSALS)
			if (pattern.test(text)) return { ok: false, message };
		if (/form has a file question/.test(text))
			return {
				ok: false,
				message: "A few things are needed before it can go live.",
				needs: ["Remove the file upload question: uploads aren't ready yet"],
			};
		if (/events_public_is_complete|events_public_has_link/.test(text))
			return {
				ok: false,
				message:
					"Something it needs changed just now. Reload the page and try again.",
			};
		if (/row-level security|permission denied/.test(text))
			return { ok: false, message: NOT_ALLOWED };
		throw error;
	}
}
