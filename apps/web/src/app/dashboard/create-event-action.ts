"use server";

import {
	createEventInput,
	isTimeZone,
	EVENT_TITLE_MAX,
	numberedSlug,
	slugFromTitle,
} from "@makemyevent/core";
import { Prisma } from "@makemyevent/db";
import { redirect } from "next/navigation";
import { BUSINESS } from "@/lib/business";
import { asUser } from "@/lib/db";
import { limited } from "@/lib/rate-limit";
import { requireUser } from "@/lib/require-user";
import type { CurrentUser } from "@/lib/supabase/identity";
import { displayNameOf } from "./workspaces";

/** What the popup shows when creating fails; null before the first try. */
export type CreateEventState = {
	field: "title" | "host" | null;
	message: string;
} | null;

/**
 * The signed-in account has no user record of its own because its email
 * still belongs to an earlier one: that sign-in account was deleted in
 * Supabase, and signing in again made a new one. The earlier record keeps
 * the person's events, so it isn't taken over here; someone moves it to
 * the new account by hand.
 */
class AccountNotLinked extends Error {}

/** The organization chosen as host is not one this person may create in. */
class NotYourOrganization extends Error {}

const NOT_LINKED = `Your email belongs to an earlier account that was removed, so this sign-in can't create events yet. Email ${BUSINESS.email} and we'll move your events to it.`;

/** Numbered addresses tried before falling back to a random ending. */
const NUMBERED_ATTEMPTS = 20;

/**
 * Creates a draft event from the Create Event popup and opens its Event Page
 * section, where the rest is filled in.
 *
 * The draft starts with the name, its address and a General Pass ticket, so
 * every event has at least one ticket from the first moment. Nothing about
 * it is public until it is published.
 *
 * The address comes from the name. Drafts of other hosts are invisible here,
 * so a taken address is found by the database refusing it, and the next
 * number is tried: carnival, carnival-2, carnival-3…
 */
export async function createEvent(
	_previous: CreateEventState,
	form: FormData,
): Promise<CreateEventState> {
	// A new event is a private draft, which needs no second step. Someone who
	// has an authenticator enters its code first, and comes back to the name
	// they typed.
	const typed = form.get("title");
	const back =
		typeof typed === "string" && typed.trim()
			? `/events/new?${new URLSearchParams({ title: typed.trim().slice(0, EVENT_TITLE_MAX) })}`
			: "/events/new";
	const user = await requireUser(back, "self");

	const parsed = createEventInput.safeParse({
		title: form.get("title"),
		host: form.get("host"),
	});
	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		const field = issue?.path[0] === "host" ? "host" : "title";
		return { field, message: issue?.message ?? "Check the event name." };
	}
	const { title } = parsed.data;
	const organizationId = parsed.data.host === "me" ? null : parsed.data.host;
	// The host's own zone, as a start; without one the Event Page asks.
	const zone = form.get("timeZone");
	const timeZone = typeof zone === "string" && isTimeZone(zone) ? zone : null;

	const slow = await limited("event.create", { user: user.id });
	if (slow) return { field: null, message: slow.message };

	const base = slugFromTitle(title);
	let slug: string | null = null;
	try {
		for (
			let attempt = 1;
			attempt <= NUMBERED_ATTEMPTS + 1 && !slug;
			attempt++
		) {
			const candidate =
				attempt <= NUMBERED_ATTEMPTS
					? numberedSlug(base, attempt)
					: numberedSlug(base, 1000 + Math.floor(Math.random() * 9000));
			slug = await insertDraft(
				user,
				title,
				timeZone,
				candidate,
				organizationId,
			);
		}
	} catch (error) {
		if (error instanceof NotYourOrganization)
			return { field: "host", message: "Choose who hosts the event." };
		if (!(error instanceof AccountNotLinked)) throw error;
		// For whoever answers the email: which sign-in, never the address.
		console.error(
			JSON.stringify({
				event: "create_event.account_not_linked",
				user: user.id,
			}),
		);
		return { field: null, message: NOT_LINKED };
	}
	if (!slug)
		return {
			field: null,
			message:
				"That name is very popular. Try adding a word, like the city or year.",
		};

	// ?created asks, once, who should find it (see VisibilityDialog).
	redirect(`/dashboard/${encodeURIComponent(slug)}/edit?created=1`);
}

/**
 * One try at an address. Returns it once the draft exists, or null when the
 * address is taken.
 */
async function insertDraft(
	user: CurrentUser,
	title: string,
	timeZone: string | null,
	slug: string,
	organizationId: string | null,
): Promise<string | null> {
	try {
		await asUser(user, async (tx) => {
			// Their own row, on the first thing they create. Written from the
			// verified session; an existing row is left as it is.
			await tx.user.createMany({
				data: [
					{
						id: user.id,
						email: (user.email ?? "").toLowerCase(),
						displayName: displayNameOf(user),
					},
				],
				skipDuplicates: true,
			});
			// Skipped above when the email is already another record's: then
			// this sign-in has none, and the event below would have no host.
			const own = await tx.user.findUnique({
				where: { id: user.id },
				select: { id: true },
			});
			if (!own) throw new AccountNotLinked();
			// Row-level security refuses another's organization too; asked
			// first so the person hears which choice was wrong.
			if (organizationId) {
				// Its owner, admins and organizers create its events.
				const [access] = await tx.$queryRaw<{ role: string | null }[]>`
					SELECT app.org_access(${organizationId}::uuid) AS role
				`;
				if (!access?.role || access.role === "volunteer")
					throw new NotYourOrganization();
			}
			await tx.event.create({
				data: {
					hostUserId: user.id,
					organizationId,
					slug,
					title,
					timeZone,
					ticketTypes: { create: { name: "General Pass" } },
				},
				select: { id: true },
			});
		});
		return slug;
	} catch (error) {
		if (isSlugTaken(error)) return null;
		throw error;
	}
}

function isSlugTaken(error: unknown): boolean {
	if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
	if (error.code !== "P2002") return false;
	return JSON.stringify(error.meta ?? {}).includes("slug");
}
