import "server-only";
import { sheetCsvUrl } from "@makemyevent/core";

/**
 * Reading a Google Sheet someone shared, for the imports that take one:
 * guests (Guests → Bulk upload) and questions (Form Builder → Import).
 */

/** A body read no further than the limit, however long it claims to be. */
async function capped(
	response: Response,
	limit: number,
): Promise<string | null> {
	const reader = response.body?.getReader();
	if (!reader) return "";
	const decoder = new TextDecoder();
	let text = "";
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		text += decoder.decode(value, { stream: true });
		if (text.length > limit) {
			await reader.cancel();
			return null;
		}
	}
	return text + decoder.decode();
}

/**
 * A Google Sheet as CSV. Only docs.google.com's own export, following only
 * its redirect to googleusercontent.com, with a time limit and a size cap:
 * the server fetches nothing else, whatever link is pasted.
 */
export async function fetchSheet(
	link: string,
	limit: number,
): Promise<{ ok: true; text: string } | { ok: false; message: string }> {
	const url = sheetCsvUrl(link);
	if (!url)
		return {
			ok: false,
			message:
				"Paste a Google Sheets link, like https://docs.google.com/spreadsheets/d/…",
		};
	const notShared = {
		ok: false as const,
		message:
			"That sheet isn’t shared. In Google Sheets, Share → General access → Anyone with the link (Viewer), then try again.",
	};
	try {
		let response = await fetch(url, {
			redirect: "manual",
			signal: AbortSignal.timeout(10_000),
		});
		if (response.status >= 300 && response.status < 400) {
			const next = response.headers.get("location");
			if (!next) return notShared;
			const target = new URL(next, url);
			if (
				target.protocol !== "https:" ||
				!target.hostname.endsWith(".googleusercontent.com")
			)
				return notShared;
			response = await fetch(target, {
				redirect: "error",
				signal: AbortSignal.timeout(10_000),
			});
		}
		if (!response.ok) return notShared;
		if (!(response.headers.get("content-type") ?? "").includes("text/csv"))
			return notShared;
		const text = await capped(response, limit);
		if (text === null)
			return {
				ok: false,
				message: `That sheet is too large: up to about ${Math.round(limit / 1000)} KB.`,
			};
		return { ok: true, text };
	} catch {
		return {
			ok: false,
			message:
				"Google Sheets didn’t answer. Try again, or download it as CSV and upload that.",
		};
	}
}
