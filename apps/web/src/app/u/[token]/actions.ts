"use server";

import { limited } from "@/lib/rate-limit";
import { unsubscribe } from "@/lib/unsubscribe";

export type UnsubscribeResult = { ok: true } | { ok: false; message: string };

/** The button on the unsubscribe page. */
export async function unsubscribeMe(token: string): Promise<UnsubscribeResult> {
	if (typeof token !== "string")
		return { ok: false, message: "This link doesn't work." };
	const slow = await limited("unsubscribe", {});
	if (slow) return { ok: false, message: slow.message };
	return (await unsubscribe(token))
		? { ok: true }
		: { ok: false, message: "This link doesn't work." };
}
