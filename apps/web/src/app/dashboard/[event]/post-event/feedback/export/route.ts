import { csvLine, FEEDBACK_LABELS } from "@makemyevent/core";
import { asUser } from "@/lib/db";
import { limited } from "@/lib/rate-limit";
import { loadManagedEvent } from "../../../load-event";
import { exactTime } from "../../../overview/time-ago";

/**
 * Every rating and comment as CSV, newest first. The name is given only
 * beside a comment, as on the page: a rating on its own stays anonymous
 * (app.event_feedback_answers never returns its name). Only those who
 * manage the event may download it, and each download is written to the
 * audit log in the transaction that reads it, as the guest list's is.
 */
export async function GET(
	_request: Request,
	{ params }: { params: Promise<{ event: string }> },
) {
	const { event: slug } = await params;
	const event = await loadManagedEvent(slug, "post-event");
	if (event.role === "volunteer")
		return new Response(
			"Only those who manage the event can download feedback.",
			{ status: 403 },
		);
	const slow = await limited("feedback.export", { user: event.viewer.id });
	if (slow)
		return new Response(slow.message, {
			status: 429,
			headers: {
				"Retry-After": String(slow.retryAfter),
				"Cache-Control": "no-store",
			},
		});

	const body = await asUser(event.viewer, async (tx) => {
		const rows = await tx.$queryRaw<
			{
				guest_name: string | null;
				rating: number;
				comment: string | null;
				updated_at: Date;
			}[]
		>`SELECT * FROM app.event_feedback_answers(${event.id}::uuid)`;
		let csv = `﻿${csvLine(["Rating", "Meaning", "Comment", "Name", "Answered"])}`;
		for (const row of rows)
			csv += csvLine([
				String(row.rating),
				FEEDBACK_LABELS[row.rating - 1] ?? "",
				row.comment ?? "",
				row.guest_name ?? "",
				exactTime(row.updated_at, event.timeZone),
			]);
		await tx.auditLog.create({
			data: {
				eventId: event.id,
				action: "feedback.export",
				details: { count: rows.length },
			},
		});
		return csv;
	});

	const date = new Date().toISOString().slice(0, 10);
	return new Response(new Blob([body]).stream(), {
		headers: {
			"Content-Type": "text/csv; charset=utf-8",
			"Content-Disposition": `attachment; filename="${slug}-feedback-${date}.csv"`,
			"Cache-Control": "no-store",
		},
	});
}
