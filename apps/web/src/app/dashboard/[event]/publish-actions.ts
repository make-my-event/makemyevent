"use server";

import { recordId } from "@makemyevent/core";
import { revalidatePath } from "next/cache";
import { asUser } from "@/lib/db";
import { publicPageChanged } from "@/lib/public-event";
import { limited } from "@/lib/rate-limit";
import { bringingPeopleIn } from "@/lib/require-user";
import { publishNeeds } from "./publish-check";

export type PublishResult =
	| { ok: true }
	| { ok: false; message: string; needs?: string[] };

const NOT_ALLOWED =
	"You can't publish this event. Ask its owner or an admin for the Organizer role.";

/**
 * Publish puts the event's page live at its address; Unpublish takes it back
 * to a draft only the team sees. Guests already registered keep their places.
 *
 * Making a page public brings people in, so it needs two-step sign-in like
 * inviting a guest. Row-level security lets only those who manage the event
 * change its status; the database refuses an event that isn't complete and
 * writes each change to the audit log (20261129100000_self_registration).
 *
 * Currency: no screen sets one yet, and every ticket is free until payments
 * exist. Publishing an event without one sets INR, the currency Cashfree
 * takes.
 */
export async function setPublished(
	eventId: string,
	publish: boolean,
): Promise<PublishResult> {
	if (!recordId.safeParse(eventId).success || typeof publish !== "boolean")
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
			if (event.status === "cancelled")
				return {
					result: {
						ok: false,
						message: "A cancelled event can't be published again.",
					} as const,
				};
			if (publish) {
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
				data: publish
					? { status: "published", currency: event.currency ?? "INR" }
					: { status: "draft" },
			});
			if (count === 0)
				return { result: { ok: false, message: NOT_ALLOWED } as const };
			return { result: { ok: true } as const, slug: event.slug };
		});
		if (outcome.result.ok && outcome.slug) {
			publicPageChanged(eventId, outcome.slug);
			revalidatePath("/dashboard", "layout");
		}
		return outcome.result;
	} catch (error) {
		const text = error instanceof Error ? error.message : "";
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
