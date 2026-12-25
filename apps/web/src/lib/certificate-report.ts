import "server-only";
import type { Tx } from "@makemyevent/db";
import { signCertificate } from "./certificate-token";
import { EMAIL_ATTEMPTS_MAX } from "./certificate-send";
import { env } from "./env";

/**
 * What became of a certificate's sending, for the organizer: counts for
 * each certificate of the event in one query, and the guests of the one
 * open. "Viewed" is the guest opening their certificate page; there is no
 * tracking in the email. Tests count nowhere.
 */

export type IssueStats = {
	issued: number;
	delivered: number;
	viewed: number;
	/** Bounced or marked as spam. */
	bounced: number;
	failed: number;
	waiting: number;
	revoked: number;
	/** Name fixes guests asked for that wait for an answer. */
	fixes: number;
};

export const NO_STATS: IssueStats = {
	issued: 0,
	delivered: 0,
	viewed: 0,
	bounced: 0,
	failed: 0,
	waiting: 0,
	revoked: 0,
	fixes: 0,
};

export async function issueStats(
	tx: Tx,
	eventId: string,
): Promise<Map<string, IssueStats>> {
	const rows = await tx.$queryRaw<
		{
			certificate_id: string;
			issued: bigint;
			delivered: bigint;
			viewed: bigint;
			bounced: bigint;
			failed: bigint;
			waiting: bigint;
			revoked: bigint;
			fixes: bigint;
		}[]
	>`
		SELECT certificate_id::text,
			count(*) FILTER (WHERE revoked_at IS NULL) AS issued,
			count(*) FILTER (WHERE revoked_at IS NULL
				AND (email_state = 'delivered' OR viewed_at IS NOT NULL)) AS delivered,
			count(*) FILTER (WHERE revoked_at IS NULL AND viewed_at IS NOT NULL) AS viewed,
			count(*) FILTER (WHERE revoked_at IS NULL
				AND email_state IN ('bounced', 'complained')) AS bounced,
			count(*) FILTER (WHERE revoked_at IS NULL AND emailed_at IS NULL
				AND email_attempts >= ${EMAIL_ATTEMPTS_MAX}) AS failed,
			count(*) FILTER (WHERE revoked_at IS NULL AND emailed_at IS NULL
				AND email_attempts < ${EMAIL_ATTEMPTS_MAX}) AS waiting,
			count(*) FILTER (WHERE revoked_at IS NOT NULL) AS revoked,
			(SELECT count(*) FROM certificate_name_fixes f
				WHERE f.event_id = ${eventId}::uuid
					AND f.certificate_id = i.certificate_id
					AND f.state = 'pending') AS fixes
		FROM certificate_issues i
		WHERE event_id = ${eventId}::uuid AND NOT is_test
		GROUP BY certificate_id`;
	return new Map(
		rows.map((r) => [
			r.certificate_id,
			{
				issued: Number(r.issued),
				delivered: Number(r.delivered),
				viewed: Number(r.viewed),
				bounced: Number(r.bounced),
				failed: Number(r.failed),
				waiting: Number(r.waiting),
				revoked: Number(r.revoked),
				fixes: Number(r.fixes),
			},
		]),
	);
}

export type IssueStatus =
	| "waiting"
	| "sent"
	| "delivered"
	| "viewed"
	| "bounced"
	| "spam"
	| "failed"
	| "revoked";

export type IssueRow = {
	id: string;
	name: string;
	email: string;
	code: string;
	status: IssueStatus;
	/** The guest's own link, for the organizer to open or share. */
	href: string;
};

/** The report's list: the most a page holds, newest guests' last. */
export const ISSUE_ROWS_MAX = 500;

export async function issueRows(
	tx: Tx,
	eventId: string,
	certificateId: string,
	master: Buffer | null,
): Promise<{ rows: IssueRow[]; total: number }> {
	const where = { eventId, certificateId, isTest: false };
	const [found, total] = await Promise.all([
		tx.certificateIssue.findMany({
			where,
			orderBy: [
				{ revokedAt: { sort: "desc", nulls: "first" } },
				{ name: "asc" },
			],
			take: ISSUE_ROWS_MAX,
			select: {
				id: true,
				name: true,
				email: true,
				code: true,
				emailedAt: true,
				emailAttempts: true,
				emailState: true,
				viewedAt: true,
				revokedAt: true,
			},
		}),
		tx.certificateIssue.count({ where }),
	]);
	return {
		total,
		rows: found.map((i) => ({
			id: i.id,
			name: i.name,
			email: i.email,
			code: i.code,
			status: i.revokedAt
				? "revoked"
				: i.emailState === "bounced"
					? "bounced"
					: i.emailState === "complained"
						? "spam"
						: i.viewedAt
							? "viewed"
							: i.emailState === "delivered"
								? "delivered"
								: i.emailedAt
									? "sent"
									: i.emailAttempts >= EMAIL_ATTEMPTS_MAX
										? "failed"
										: "waiting",
			href: master ? `${env.appUrl}/c/${signCertificate(master, i.id)}` : "",
		})),
	};
}

/** A guest's name fix waiting for the organizer's answer. */
export type NameFixRow = {
	id: string;
	issueId: string;
	oldName: string;
	newName: string;
	reason: string | null;
	askedAt: string;
};

/** Every open name fix of one certificate, oldest first. */
export async function nameFixRows(
	tx: Tx,
	eventId: string,
	certificateId: string,
): Promise<NameFixRow[]> {
	const found = await tx.certificateNameFix.findMany({
		where: { eventId, certificateId, state: "pending" },
		orderBy: { askedAt: "asc" },
		take: ISSUE_ROWS_MAX,
		select: {
			id: true,
			issueId: true,
			oldName: true,
			newName: true,
			reason: true,
			askedAt: true,
		},
	});
	return found.map((f) => ({ ...f, askedAt: f.askedAt.toISOString() }));
}
