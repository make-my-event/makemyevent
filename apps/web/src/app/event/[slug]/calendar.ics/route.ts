import { icsFile, icsFileName } from "@makemyevent/core";
import { draftFor, publicEvent } from "@/lib/public-event";
import { siteUrl } from "@/lib/site";
import { getCurrentUser } from "@/lib/supabase/identity";
import { calendarEventOf } from "../event-calendar";

/**
 * Add to calendar → Apple / other: the event as an .ics file. A published
 * event for anyone, from the same cache as its page; a draft only for its
 * team, as their preview. Nothing in it the page doesn't already show.
 */
export async function GET(
	_request: Request,
	{ params }: { params: Promise<{ slug: string }> },
): Promise<Response> {
	const { slug } = await params;
	let event = await publicEvent(slug);
	const preview = !event;
	if (!event) {
		const user = await getCurrentUser();
		event = user ? await draftFor(user, slug) : null;
	}
	const entry = event
		? calendarEventOf(
				event,
				siteUrl(`/event/${encodeURIComponent(event.slug)}`),
			)
		: null;
	if (!event || !entry || event.status === "cancelled")
		return new Response("Not found", { status: 404 });

	return new Response(icsFile(entry), {
		headers: {
			"Content-Type": "text/calendar; charset=utf-8",
			"Content-Disposition": `attachment; filename="${icsFileName(event.title)}"`,
			// A draft is the team's alone; a public event may sit in a cache
			// as long as its page does.
			"Cache-Control": preview
				? "private, no-store"
				: "public, max-age=300, s-maxage=300",
			"X-Content-Type-Options": "nosniff",
		},
	});
}
