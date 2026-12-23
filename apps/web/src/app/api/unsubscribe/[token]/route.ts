import { NextResponse } from "next/server";
import { limited, tooMany } from "@/lib/rate-limit";
import { unsubscribe } from "@/lib/unsubscribe";

/**
 * One-click unsubscribe (RFC 8058): the button a mail app shows from the
 * List-Unsubscribe headers posts here, with no page and no sign-in. The
 * token is the server's own signed link, so only that guest's address is
 * ever unsubscribed, and from that one event.
 */

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ token: string }> };

export async function POST(_request: Request, { params }: Props) {
	const slow = await limited("unsubscribe", {});
	if (slow) return tooMany(slow);
	const { token } = await params;
	const done = await unsubscribe(decodeURIComponent(token));
	return new NextResponse(null, {
		status: done ? 200 : 404,
		headers: { "cache-control": "no-store" },
	});
}
