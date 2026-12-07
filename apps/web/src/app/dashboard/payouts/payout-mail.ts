import "server-only";
import { formatRupees } from "@makemyevent/core";
import { sendEmail } from "@/lib/email";
import { env } from "@/lib/env";
import { escapeHtml } from "@/lib/text";

/**
 * Notices about money leaving: payout details changed, a withdrawal asked
 * for, paid or rejected. Plain and short; they say what happened, to where
 * (only the hint), and where to look. A failure to send is logged and never
 * stops the change it reports.
 */

type Notice = {
	to: readonly string[];
	subject: string;
	lines: readonly string[];
	link: { label: string; path: string };
	/** One send per notice and recipient, however often the request runs. */
	key: string;
};

export async function sendNotice(notice: Notice): Promise<void> {
	const url = `${env.appUrl}${notice.link.path}`;
	const text = `${notice.lines.join("\n\n")}\n\n${notice.link.label}: ${url}\n`;
	const html = `${notice.lines
		.map((line) => `<p style="margin:0 0 16px">${escapeHtml(line)}</p>`)
		.join("")}<p style="margin:0"><a href="${escapeHtml(url)}">${escapeHtml(
		notice.link.label,
	)}</a></p>`;
	const recipients = [...new Set(notice.to.map((t) => t.toLowerCase()))];
	await Promise.all(
		recipients.map(async (to) => {
			const result = await sendEmail({
				to,
				subject: notice.subject,
				text,
				html,
				idempotencyKey: `${notice.key}:${to}`.slice(0, 256),
			});
			if (!result.ok) console.error("payout notice not sent:", result.message);
		}),
	);
}

export const money = (minor: bigint) => formatRupees(minor);
